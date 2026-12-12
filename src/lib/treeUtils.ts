import type {
  HomeboxLabel,
  HomeboxLabelTreeNode,
  HomeboxLocationTreeNode,
} from '../types/homebox';

/**
 * Maps every location/tote ID to its full ancestor breadcrumb path:
 * [RootLocation, ..., ImmediateParent, TargetLocation]
 */
export function buildLocationAncestorMap(
  tree: HomeboxLocationTreeNode[]
): Map<string, HomeboxLocationTreeNode[]> {
  const map = new Map<string, HomeboxLocationTreeNode[]>();

  const walk = (nodes: HomeboxLocationTreeNode[], trail: HomeboxLocationTreeNode[]) => {
    for (const node of nodes) {
      const nextTrail = [...trail, node];
      map.set(node.id, nextTrail);
      if (node.children && node.children.length > 0) {
        walk(node.children, nextTrail);
      }
    }
  };

  walk(tree, []);
  return map;
}

/**
 * Identifies whether a location tree node is a Tote based on Homebox Entity Type metadata.
 */
export function isToteLocationNode(
  node: Pick<HomeboxLocationTreeNode, 'entityType' | 'entityTypeName' | 'type'>
): boolean {
  const typeName = (
    node.entityType?.name ||
    node.entityTypeName ||
    node.type ||
    ''
  )
    .trim()
    .toLowerCase();
  if (!typeName) return false;
  return typeName === 'tote' || typeName.includes('tote');
}

/**
 * Returns true when a node represents a navigable Location or Container
 * (including Locations, Totes, and any custom location entity types, while
 * excluding plain non-location Items).
 */
export function isSelectableLocationNode(node: HomeboxLocationTreeNode): boolean {
  if (isToteLocationNode(node)) return true;
  if (node.isLocation === true || node.entityType?.isLocation === true) return true;
  const typeName = (
    node.entityType?.name ||
    node.entityTypeName ||
    node.type ||
    ''
  )
    .trim()
    .toLowerCase();
  if (typeName === 'item' || typeName === 'global.item') return false;
  return node.isLocation !== false && node.entityType?.isLocation !== false;
}

/**
 * Finds a node by ID anywhere inside a location tree.
 */
export function findLocationTreeNode(
  tree: HomeboxLocationTreeNode[],
  id: string
): HomeboxLocationTreeNode | null {
  for (const node of tree) {
    if (node.id === id) return node;
    if (node.children && node.children.length > 0) {
      const found = findLocationTreeNode(node.children, id);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Collects the node's own ID plus every nested descendant ID (both sub-locations and totes)
 * so viewing a parent location displays items stored anywhere underneath it.
 */
export function collectDescendantLocationIds(node: HomeboxLocationTreeNode): string[] {
  const ids: string[] = [node.id];
  const walk = (children?: HomeboxLocationTreeNode[]) => {
    if (!children) return;
    for (const child of children) {
      ids.push(child.id);
      if (child.children && child.children.length > 0) {
        walk(child.children);
      }
    }
  };
  walk(node.children);
  return ids;
}

/**
 * Computes the set of location IDs that cannot be selected as a destination parent
 * when moving one or more locations (each moved location itself plus all of its
 * nested descendants) to prevent circular parent hierarchies.
 */
export function collectBlockedTargetParentIds(
  tree: HomeboxLocationTreeNode[],
  movingLocationIds: string[]
): Set<string> {
  const blocked = new Set<string>();
  for (const id of movingLocationIds) {
    if (!id) continue;
    blocked.add(id);
    const node = findLocationTreeNode(tree, id);
    if (node) {
      for (const descId of collectDescendantLocationIds(node)) {
        blocked.add(descId);
      }
    }
  }
  return blocked;
}

/**
 * Formats a location's full ancestor hierarchy path (e.g. "Garage › East Wall")
 * using the precomputed ancestor map, falling back to its plain name.
 */
export function formatLocationPathLabel(
  locationId: string,
  fallbackName: string,
  ancestorMap?: Map<string, HomeboxLocationTreeNode[]>
): string {
  const trail = ancestorMap?.get(locationId);
  if (trail && trail.length > 0) {
    return trail.map((n) => n.name).join(' › ');
  }
  return fallbackName;
}

/**
 * Returns direct child Locations of a node, explicitly excluding Totes.
 */
export function getDirectChildLocations(
  node: HomeboxLocationTreeNode | null | undefined
): HomeboxLocationTreeNode[] {
  if (!node?.children || node.children.length === 0) return [];
  return node.children.filter((child) => isSelectableLocationNode(child));
}

/**
 * Recursively filters a location tree by search query, keeping any node whose
 * name/description matches OR that has a matching descendant, and returns the
 * set of ancestor IDs that should be auto-expanded.
 */
export function filterLocationTree(
  tree: HomeboxLocationTreeNode[],
  query: string
): {
  nodes: HomeboxLocationTreeNode[];
  autoExpandIds: Record<string, boolean>;
} {
  const q = query.trim().toLowerCase();
  if (!q) {
    return { nodes: tree, autoExpandIds: {} };
  }

  const autoExpandIds: Record<string, boolean> = {};

  const walk = (list: HomeboxLocationTreeNode[]): HomeboxLocationTreeNode[] => {
    const out: HomeboxLocationTreeNode[] = [];
    for (const node of list) {
      const selfMatches =
        node.name.toLowerCase().includes(q) ||
        (node.description || '').toLowerCase().includes(q);
      const matchingChildren = node.children ? walk(node.children) : [];

      if (selfMatches || matchingChildren.length > 0) {
        if (matchingChildren.length > 0) {
          autoExpandIds[node.id] = true;
        }
        out.push({
          ...node,
          children: selfMatches && matchingChildren.length === 0 ? node.children : matchingChildren,
        });
      }
    }
    return out;
  };

  return { nodes: walk(tree), autoExpandIds };
}

/**
 * Normalizes Homebox native parent-child tags into a clean nested tree.
 * Works whether the API returns an already-nested tree (/tags/tree) or a flat
 * array with `parentId` / `parent.id`.
 */
export function normalizeLabelTree(
  rawNodes: Array<HomeboxLabel | HomeboxLabelTreeNode>
): HomeboxLabelTreeNode[] {
  if (!Array.isArray(rawNodes) || rawNodes.length === 0) return [];

  const hasEmbeddedChildren = rawNodes.some(
    (n) =>
      'children' in n &&
      Array.isArray((n as HomeboxLabelTreeNode).children) &&
      (n as HomeboxLabelTreeNode).children!.length > 0
  );

  const sortTree = (nodes: HomeboxLabelTreeNode[]): HomeboxLabelTreeNode[] =>
    [...nodes]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((n) => ({
        ...n,
        children: n.children ? sortTree(n.children) : [],
      }));

  if (hasEmbeddedChildren) {
    return sortTree(rawNodes as HomeboxLabelTreeNode[]);
  }

  // Build tree from native parentId / parent.id links
  const byId = new Map<string, HomeboxLabelTreeNode>();
  for (const item of rawNodes) {
    byId.set(item.id, { ...item, children: [] });
  }

  const roots: HomeboxLabelTreeNode[] = [];
  for (const node of byId.values()) {
    const pid = node.parentId || node.parent?.id || null;
    if (pid && pid !== node.id && byId.has(pid)) {
      byId.get(pid)!.children!.push(node);
    } else {
      roots.push(node);
    }
  }

  return sortTree(roots);
}

/**
 * Flattens a nested label tree into indented options for parent-label dropdowns.
 */
export function flattenLabelTree(
  tree: HomeboxLabelTreeNode[],
  depth = 0
): Array<{ id: string; name: string; depth: number; color?: string }> {
  const out: Array<{ id: string; name: string; depth: number; color?: string }> = [];
  for (const node of tree) {
    out.push({ id: node.id, name: node.name, depth, color: node.color });
    if (node.children && node.children.length > 0) {
      out.push(...flattenLabelTree(node.children, depth + 1));
    }
  }
  return out;
}
