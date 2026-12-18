import { getChildElementsByTag, getOptionalElementByTag } from './utils';

/**
 * One xLights model group, as declared in
 * `<modelGroups><modelGroup name=".." models="A,B,Other Group,Tree/Star"/></modelGroups>`
 * inside `xlights_rgbeffects.xml`.
 */
export interface ModelGroupInfo {
    name: string;
    /**
     * Members exactly as listed, in order: model names, other group names,
     * and submodels as "Model/Submodel".
     */
    members: string[];
    /** Preview / layout group the model group is shown in. */
    layoutGroup?: string;
}

/** A model group with its nested groups resolved away. */
export interface FlatModelGroup {
    name: string;
    /** Whole models in the group or any group inside it, each once, in first-seen order. */
    models: string[];
    /** Submodels as "Model/Submodel", likewise. */
    subModels: string[];
    /** Members that are neither a group nor (when `isModel` is given) a known model or a submodel of one. */
    missing: string[];
}

/**
 * Parse the `<modelGroups>` section of an xLights `xlights_rgbeffects.xml`.
 *
 * Returns one `ModelGroupInfo` per `<modelGroup>` child, in document order.
 * Groups without a name are skipped; a group with no members is kept with an
 * empty list. Returns `[]` when the section is absent.
 */
export function getAllModelGroups(rgbeffectsDoc: Document): ModelGroupInfo[] {
    const root = rgbeffectsDoc.documentElement;
    if (!root) return [];
    const container = getOptionalElementByTag(root, 'modelGroups');
    if (!container) return [];

    const groups: ModelGroupInfo[] = [];
    for (const el of getChildElementsByTag(container, 'modelGroup')) {
        const name = (el.getAttribute('name') ?? '').trim();
        if (!name) continue;
        const members = (el.getAttribute('models') ?? '')
            .split(',')
            .map((m) => m.trim())
            .filter((m) => m.length > 0);
        const layoutGroup = (el.getAttribute('LayoutGroup') ?? '').trim();
        groups.push({ name, members, ...(layoutGroup ? { layoutGroup } : {}) });
    }
    return groups;
}

/**
 * Resolve groups inside groups, so each group is just the models and
 * submodels it reaches. A group that contains itself, directly or through
 * others, is followed once.
 *
 * `isModel` tells a model from a submodel when a model's own name holds a
 * slash, and lets members that name nothing be reported as `missing`.
 * Without it every member that is not a group counts as a model, or as a
 * submodel when it has a slash.
 */
export function flattenModelGroups(groups: ModelGroupInfo[], isModel?: (name: string) => boolean): FlatModelGroup[] {
    const byName = new Map<string, ModelGroupInfo>();
    for (const g of groups) if (!byName.has(g.name)) byName.set(g.name, g);

    return groups.map((g) => {
        const models = new Set<string>();
        const subModels = new Set<string>();
        const missing = new Set<string>();
        const visited = new Set<string>();
        const walk = (group: ModelGroupInfo) => {
            if (visited.has(group.name)) return;
            visited.add(group.name);
            for (const m of group.members) {
                const inner = byName.get(m);
                if (inner) {
                    walk(inner);
                } else if (isModel ? isModel(m) : !m.includes('/')) {
                    models.add(m);
                } else if (m.includes('/') && (!isModel || parentIsModel(m, isModel))) {
                    subModels.add(m);
                } else {
                    missing.add(m);
                }
            }
        };
        walk(g);
        return { name: g.name, models: [...models], subModels: [...subModels], missing: [...missing] };
    });
}

/** True when some prefix of "A/B/C" up to a slash is a model. */
function parentIsModel(name: string, isModel: (name: string) => boolean): boolean {
    for (let i = name.indexOf('/'); i >= 0; i = name.indexOf('/', i + 1)) {
        if (isModel(name.slice(0, i))) return true;
    }
    return false;
}
