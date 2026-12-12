import { useSyncExternalStore } from 'react';
import {
  ConnectionClosedError,
  ImageEncoder,
  LabelType,
  NiimbotBluetoothClient,
  PageColorType,
  PrinterErrorCode,
  PrinterModel,
  PrintError,
  getPrinterMetaByModel,
  type PrintDirection,
  type PrintTaskName,
} from '@mmote/niimbluelib';
import type {
  NiimbotModelId,
  PrinterLabelSettings,
  PrintLabelPayload,
} from '../types/homebox';
import { renderLabelToCanvas } from './labelRenderer';

export type PrinterConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error';

export type PrinterJobState =
  | 'idle'
  | 'connecting'
  | 'preparing'
  | 'sending'
  | 'printing'
  | 'success'
  | 'error';

export interface PrinterRuntimeState {
  supported: boolean;
  connectionState: PrinterConnectionState;
  connectionError: string | null;
  deviceName: string | null;
  detectedModel: string | null;
  detectedDpi: number | null;
  detectedPrintheadPx: number | null;
  detectedDirection: PrintDirection | null;
  batteryPercent: number | null;
  lidClosed: boolean | null;
  paperInserted: boolean | null;
  printState: PrinterJobState;
  statusMessage: string;
  errorMessage: string | null;
  currentPage: number;
  totalPages: number;
  progressPercent: number;
}

function isWebBluetoothSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  try {
    return NiimbotBluetoothClient.isAvailable();
  } catch {
    return 'bluetooth' in navigator;
  }
}

export function formatPrinterError(err: unknown): string {
  if (err instanceof PrintError) {
    switch (err.reasonId) {
      case PrinterErrorCode.CoverOpen:
        return 'Printer cover is open. Close the lid firmly and try again.';
      case PrinterErrorCode.LackPaper:
      case PrinterErrorCode.PaperOutException:
      case PrinterErrorCode.ECheckPaper:
        return 'Out of label paper or paper misaligned. Check the label roll and retry.';
      case PrinterErrorCode.LowBattery:
      case PrinterErrorCode.BatteryException:
        return 'Printer battery is too low to print. Charge the Niimbot B1 and retry.';
      case PrinterErrorCode.Overheat:
        return 'Printhead overheated. Wait a minute for the printer to cool down.';
      case PrinterErrorCode.PrinterBusy:
        return 'Printer is currently busy. Wait a moment and try again.';
      case PrinterErrorCode.UserCancel:
        return 'Print job was cancelled on the printer.';
      case PrinterErrorCode.WrongPaper:
      case PrinterErrorCode.SetPaperFail:
        return 'Paper type mismatch detected by the printer. Check the installed roll.';
      case PrinterErrorCode.CanvasParameterError:
        return 'Label dimensions exceed the printer printhead limits. Try a smaller label size in Printer & Label Settings.';
      case PrinterErrorCode.ReceiveDataTimeout:
        return 'Bluetooth data transfer timed out. Move closer to the printer and retry.';
      case PrinterErrorCode.Disconnect:
        return 'Bluetooth connection dropped during printing. Reconnect and retry.';
      default:
        return err.message || `Printer reported error code ${err.reasonId}.`;
    }
  }

  if (err instanceof ConnectionClosedError) {
    return 'Bluetooth connection to the printer was closed. Please reconnect and try again.';
  }

  if (err instanceof DOMException) {
    if (err.name === 'NotFoundError') {
      return 'No printer selected. Turn on your Niimbot B1 and select it in the Bluetooth prompt.';
    }
    if (err.name === 'SecurityError') {
      return 'Bluetooth access was blocked by browser permissions.';
    }
    if (err.name === 'NetworkError') {
      return 'Could not complete Bluetooth GATT connection. Ensure the printer is powered on and nearby.';
    }
    if (err.name === 'NotSupportedError') {
      return 'Bluetooth LE is not available on this device or browser.';
    }
  }

  if (err instanceof Error) {
    const msg = err.message || '';
    if (/user cancelled|canceled|chooser/i.test(msg)) {
      return 'Bluetooth pairing was cancelled. Turn on your Niimbot B1 and try again.';
    }
    if (/gatt server is disconnected/i.test(msg)) {
      return 'Bluetooth connection dropped. Power-cycle or reconnect your Niimbot B1 and retry.';
    }
    if (/not supported|bluetooth/i.test(msg) && /available/i.test(msg)) {
      return 'Web Bluetooth is not supported in this browser. Use Chrome or Edge (Android, Windows, macOS) or Bluefy on iOS.';
    }
    return msg || 'An unexpected printer error occurred.';
  }

  return 'An unexpected printer error occurred.';
}

function fallbackTaskForModel(model: NiimbotModelId): PrintTaskName {
  switch (model) {
    case 'B1_PRO':
      return 'D110M_V4';
    case 'D110':
      return 'D110';
    case 'B21':
    case 'B3S':
    case 'B1':
    case 'auto':
    default:
      return 'B1';
  }
}

function resolveModelFallbackMeta(model: NiimbotModelId): {
  dpi: number;
  direction: PrintDirection;
  maxPrintheadPx: number;
} {
  const map: Record<NiimbotModelId, PrinterModel | null> = {
    B1: PrinterModel.B1,
    B1_PRO: PrinterModel.B1_PRO,
    B21: PrinterModel.B21,
    B3S: PrinterModel.B3S,
    D110: PrinterModel.D110,
    auto: PrinterModel.B1,
  };
  const meta = map[model] ? getPrinterMetaByModel(map[model]!) : undefined;
  const maxHeadByModel: Record<NiimbotModelId, number> = {
    B1: 384,
    auto: 384,
    B1_PRO: 576,
    B21: 384,
    B3S: 576,
    D110: 96,
  };
  return {
    dpi: meta?.dpi ?? 203,
    direction: meta?.printDirection ?? (model === 'D110' ? 'left' : 'top'),
    maxPrintheadPx: maxHeadByModel[model] ?? 384,
  };
}

class NiimbotPrinterController {
  private client: NiimbotBluetoothClient | null = null;
  private listeners = new Set<() => void>();
  private state: PrinterRuntimeState = {
    supported: isWebBluetoothSupported(),
    connectionState: 'disconnected',
    connectionError: null,
    deviceName: null,
    detectedModel: null,
    detectedDpi: null,
    detectedPrintheadPx: null,
    detectedDirection: null,
    batteryPercent: null,
    lidClosed: null,
    paperInserted: null,
    printState: 'idle',
    statusMessage: 'Ready to print',
    errorMessage: null,
    currentPage: 0,
    totalPages: 0,
    progressPercent: 0,
  };

  getState = (): PrinterRuntimeState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private updateState(patch: Partial<PrinterRuntimeState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener();
    }
  }

  private ensureClient(): NiimbotBluetoothClient {
    if (this.client) return this.client;

    const client = new NiimbotBluetoothClient();
    client.setHeartbeatInterval(3000);
    client.setHeartbeatMaxFails(4);

    client.on('connect', (e) => {
      const info = client.getPrinterInfo();
      const meta = client.getModelMetadata();
      const hb = client.getHeartbeatData();
      this.updateState({
        connectionState: 'connected',
        connectionError: null,
        deviceName: e.info.deviceName || this.state.deviceName || 'Niimbot Printer',
        detectedModel: meta?.model || null,
        detectedDpi: meta?.dpi || null,
        detectedPrintheadPx: info.printheadWidth || null,
        detectedDirection: meta?.printDirection || null,
        batteryPercent:
          typeof hb?.batteryPercents === 'number'
            ? hb.batteryPercents
            : typeof info.batteryPercents === 'number'
              ? info.batteryPercents
              : null,
        lidClosed: typeof hb?.lidClosed === 'boolean' ? hb.lidClosed : null,
        paperInserted: typeof hb?.paperInserted === 'boolean' ? hb.paperInserted : null,
      });
    });

    client.on('printerinfofetched', (e) => {
      const meta = client.getModelMetadata();
      this.updateState({
        detectedModel: meta?.model || this.state.detectedModel,
        detectedDpi: meta?.dpi || this.state.detectedDpi,
        detectedPrintheadPx: e.info.printheadWidth || this.state.detectedPrintheadPx,
        detectedDirection: meta?.printDirection || this.state.detectedDirection,
        batteryPercent:
          typeof e.info.batteryPercents === 'number'
            ? e.info.batteryPercents
            : this.state.batteryPercent,
      });
    });

    client.on('heartbeat', (e) => {
      this.updateState({
        batteryPercent:
          typeof e.data.batteryPercents === 'number'
            ? e.data.batteryPercents
            : this.state.batteryPercent,
        lidClosed:
          typeof e.data.lidClosed === 'boolean' ? e.data.lidClosed : this.state.lidClosed,
        paperInserted:
          typeof e.data.paperInserted === 'boolean'
            ? e.data.paperInserted
            : this.state.paperInserted,
      });
    });

    client.on('disconnect', () => {
      this.updateState({
        connectionState: 'disconnected',
        deviceName: null,
        detectedModel: null,
        detectedDpi: null,
        detectedPrintheadPx: null,
        detectedDirection: null,
        batteryPercent: null,
        lidClosed: null,
        paperInserted: null,
      });
    });

    client.on('printpacketprogress', (e) => {
      if (this.state.printState === 'sending' || this.state.printState === 'preparing') {
        const scaled = Math.min(55, Math.max(12, Math.round(12 + e.progress * 0.43)));
        this.updateState({
          printState: 'sending',
          progressPercent: scaled,
          statusMessage: `Transferring label data (${Math.round(e.progress)}%)...`,
        });
      }
    });

    client.on('printprogress', (e) => {
      const total = Math.max(1, e.pagesTotal || this.state.totalPages || 1);
      const rawPage = Math.max(1, Math.min(total, e.page || 1));
      const pagePct = Math.max(
        0,
        Math.min(100, Math.round(Math.max(e.pagePrintProgress || 0, e.pageFeedProgress || 0)))
      );
      const completedRatio = ((rawPage - 1) + pagePct / 100) / total;
      const overallPct = Math.min(98, Math.max(55, Math.round(55 + completedRatio * 43)));
      this.updateState({
        printState: 'printing',
        currentPage: rawPage,
        totalPages: total,
        progressPercent: overallPct,
        statusMessage:
          total > 1
            ? `Printing label ${rawPage} of ${total} (${pagePct}%)...`
            : `Printing label (${pagePct}%)...`,
      });
    });

    client.on('printend', () => {
      if (this.state.printState === 'printing' || this.state.printState === 'sending') {
        this.updateState({
          progressPercent: 99,
          statusMessage: 'Finishing print job...',
        });
      }
    });

    this.client = client;
    return client;
  }

  async connect(): Promise<boolean> {
    const supported = isWebBluetoothSupported();
    if (!supported) {
      const msg =
        'Web Bluetooth is not supported in this browser. Open Homebox Pocket in Chrome or Edge (Android, Windows, macOS) or Bluefy on iOS to print directly via Bluetooth LE.';
      this.updateState({
        supported: false,
        connectionState: 'error',
        connectionError: msg,
      });
      throw new Error(msg);
    }

    const client = this.ensureClient();
    if (client.isConnected()) {
      this.updateState({
        connectionState: 'connected',
        connectionError: null,
      });
      return true;
    }

    this.updateState({
      supported: true,
      connectionState: 'connecting',
      connectionError: null,
    });

    try {
      const conn = await client.connect();
      const info = client.getPrinterInfo();
      const meta = client.getModelMetadata();
      const hb = client.getHeartbeatData();

      this.updateState({
        connectionState: 'connected',
        connectionError: null,
        deviceName: conn.deviceName || 'Niimbot Printer',
        detectedModel: meta?.model || null,
        detectedDpi: meta?.dpi || null,
        detectedPrintheadPx: info.printheadWidth || null,
        detectedDirection: meta?.printDirection || null,
        batteryPercent:
          typeof hb?.batteryPercents === 'number'
            ? hb.batteryPercents
            : typeof info.batteryPercents === 'number'
              ? info.batteryPercents
              : null,
        lidClosed: typeof hb?.lidClosed === 'boolean' ? hb.lidClosed : null,
        paperInserted: typeof hb?.paperInserted === 'boolean' ? hb.paperInserted : null,
      });
      return true;
    } catch (err) {
      const message = formatPrinterError(err);
      this.updateState({
        connectionState: 'error',
        connectionError: message,
      });
      throw new Error(message);
    }
  }

  async disconnect(): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.disconnect();
    } catch {
      // Ignore disconnect errors
    } finally {
      this.updateState({
        connectionState: 'disconnected',
        connectionError: null,
        deviceName: null,
        detectedModel: null,
        detectedDpi: null,
        detectedPrintheadPx: null,
        detectedDirection: null,
        batteryPercent: null,
        lidClosed: null,
        paperInserted: null,
      });
    }
  }

  resetPrintStatus(): void {
    this.updateState({
      printState: 'idle',
      statusMessage: 'Ready to print',
      errorMessage: null,
      currentPage: 0,
      totalPages: 0,
      progressPercent: 0,
    });
  }

  async printLabel(options: {
    payload: PrintLabelPayload;
    printerSettings: PrinterLabelSettings;
    serverUrl: string;
    copies: number;
    customTextOverride?: string;
  }): Promise<void> {
    const safeCopies = Math.max(1, Math.min(20, Math.round(options.copies || 1)));

    this.updateState({
      printState: 'connecting',
      statusMessage: 'Checking Bluetooth printer connection...',
      errorMessage: null,
      currentPage: 0,
      totalPages: safeCopies,
      progressPercent: 5,
    });

    try {
      const client = this.ensureClient();
      if (!client.isConnected()) {
        this.updateState({
          printState: 'connecting',
          statusMessage: 'Connecting to Niimbot printer via Bluetooth LE...',
          progressPercent: 8,
        });
        await this.connect();
      }

      if (!client.isConnected()) {
        throw new Error('Printer is not connected.');
      }

      // Check cached heartbeat warnings if printer reported lid open or no paper
      if (this.state.lidClosed === false) {
        throw new Error('Printer cover is open. Close the lid firmly and try again.');
      }

      const fallbackMeta = resolveModelFallbackMeta(options.printerSettings.model);
      const modelMeta = client.getModelMetadata();
      const printerInfo = client.getPrinterInfo();

      const dpi = modelMeta?.dpi || fallbackMeta.dpi;
      const printDirection: PrintDirection =
        modelMeta?.printDirection || fallbackMeta.direction;
      const maxPrintheadPx =
        printerInfo.printheadWidth && printerInfo.printheadWidth > 0
          ? printerInfo.printheadWidth
          : fallbackMeta.maxPrintheadPx;

      this.updateState({
        printState: 'preparing',
        statusMessage: 'Rendering thermal label image...',
        progressPercent: 12,
      });

      // Render fresh offscreen canvas sized to the connected printer's exact DPI & printhead bounds
      const canvas = document.createElement('canvas');
      renderLabelToCanvas(canvas, options.payload, options.printerSettings, {
        serverUrl: options.serverUrl,
        customTextOverride: options.customTextOverride,
        dpiOverride: dpi,
        maxPrintheadPx,
        printDirection,
      });

      const encoded = ImageEncoder.encodeCanvas(
        canvas,
        PageColorType.SingleColor,
        printDirection
      );

      const taskName: PrintTaskName =
        client.getPrintTaskType() || fallbackTaskForModel(options.printerSettings.model);

      const density = Math.max(
        modelMeta?.densityMin ?? 1,
        Math.min(modelMeta?.densityMax ?? 5, options.printerSettings.density || 3)
      );

      const printTask = client.protocol.newPrintTask(taskName, {
        totalPages: safeCopies,
        density,
        labelType: LabelType.WithGaps,
        pageColor: PageColorType.SingleColor,
        statusPollIntervalMs: 250,
        statusTimeoutMs: 12_000,
        pageTimeoutMs: 15_000,
      });

      this.updateState({
        printState: 'sending',
        statusMessage: `Sending label to ${this.state.deviceName || 'printer'}...`,
        progressPercent: 15,
      });

      try {
        await printTask.printInit();
        await printTask.printPage(encoded, safeCopies);
        await printTask.waitForPageFinished();

        this.updateState({
          printState: 'printing',
          currentPage: 1,
          totalPages: safeCopies,
          progressPercent: Math.max(this.state.progressPercent, 58),
          statusMessage:
            safeCopies > 1
              ? `Printing 1 of ${safeCopies} labels...`
              : 'Printing label...',
        });

        await printTask.waitForFinished();
      } finally {
        try {
          await printTask.printEnd();
        } catch {
          // Ignore cleanup errors if printer already ended or disconnected
        }
      }

      this.updateState({
        printState: 'success',
        currentPage: safeCopies,
        totalPages: safeCopies,
        progressPercent: 100,
        errorMessage: null,
        statusMessage:
          safeCopies === 1
            ? 'Label printed successfully!'
            : `${safeCopies} labels printed successfully!`,
      });
    } catch (err) {
      const message = formatPrinterError(err);
      this.updateState({
        printState: 'error',
        errorMessage: message,
        statusMessage: 'Print failed',
      });
      throw new Error(message);
    }
  }
}

export const niimbotPrinter = new NiimbotPrinterController();

export function usePrinterState(): PrinterRuntimeState {
  return useSyncExternalStore(
    niimbotPrinter.subscribe,
    niimbotPrinter.getState,
    niimbotPrinter.getState
  );
}
