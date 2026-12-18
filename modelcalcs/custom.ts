import {
    NodeCoord,
    NodeLoc,
    EffectBufferDescriptionInput,
    ModelProperty,
    ModelType,
    GetNodeResult,
} from "./modelbase";
import { getChannelsPerNode } from "./channels";
import { ModelChannelInfo, defEffectBufferDescriptionOutput } from "./modelshared";
import { defNodeCoord } from "./modelshared";
import { defNodeLoc } from "./modelshared";
import { getWorldMatrixForBoxed } from "./modelshared";
import { BaseModelClass } from "./modelshared";

const customProperties: ModelProperty[] = [
    {name: 'CustomWidth', ptype: "INTEGER", fieldName: 'customWidth', xmlName: 'CustomWidth', description: "Width"},
    {name: 'CustomHeight', ptype: "INTEGER", fieldName: 'customHeight', xmlName: 'CustomHeight', description: "Height"},
    {name: 'parm3', ptype: "INTEGER", fieldName: 'parm3', xmlName: 'parm3', description: "Unused parameter"},
    {name: 'CustomDepth', ptype: "INTEGER", fieldName: 'customDepth', xmlName: 'Depth', description: "Depth"},
    {name: 'CustomModel', ptype: "STRING", fieldName: 'customModel', xmlName: 'CustomModel', description: "Model Data"},
    {name: 'CustomModelCompressed', ptype: "STRING", fieldName: 'customModelCompressed', xmlName: 'CustomModelCompressed', description: "Compressed Model Data"},
    {name: 'CustomStrings', ptype: "INTEGER", fieldName: 'numStrings', xmlName: 'CustomStrings', description: "# Strings"},
    // Note: String1, String2, ... StringN are dynamic properties parsed based on CustomStrings
    // They represent the starting node number for each string
];

// Parse custom model string format: "1,2,3;4,5,6|7,8,9;10,11,12"
// Where | separates layers, ; separates rows, , separates columns.
// The grid is padded to the declared CustomWidth x CustomHeight x Depth so
// trailing empty rows the data omits keep the nodes on their buffer rows.
function parseCustomModel(customModel: string, declWidth = 0, declHeight = 0, declDepth = 0, pad = true): number[][][] {
    const locations: number[][][] = [];
    let width = 1;

    const layers = customModel.split('|');

    for (const lv of layers) {
        const layerData: number[][] = [];
        const rows = lv.split(';');

        for (const rv of rows) {
            const cols = rv.split(',');
            if (cols.length > width) {
                width = cols.length;
            }

            const rowData: number[] = [];
            for (const value of cols) {
                const trimmed = value.trim();
                if (trimmed !== '') {
                    const num = parseInt(trimmed);
                    rowData.push(isNaN(num) ? -1 : num);
                } else {
                    rowData.push(-1);
                }
            }
            layerData.push(rowData);
        }
        locations.push(layerData);
    }

    // Ensure all rows have the same width
    for (const layer of locations) {
        for (const row of layer) {
            while (row.length < width) {
                row.push(-1);
            }
        }
    }

    return pad ? padToDeclared(locations, declWidth, declHeight, declDepth) : locations;
}

// Grow a parsed grid to the declared dimensions; never shrink it.
function padToDeclared(locations: number[][][], width: number, height: number, depth: number): number[][][] {
    let w = 0;
    for (const layer of locations) for (const row of layer) if (row.length > w) w = row.length;
    if (width > w) w = width;
    let h = 0;
    for (const layer of locations) if (layer.length > h) h = layer.length;
    if (height > h) h = height;
    while (locations.length < depth) locations.push([]);
    for (const layer of locations) {
        while (layer.length < h) layer.push([]);
        for (const row of layer) while (row.length < w) row.push(-1);
    }
    return locations;
}

// Parse compressed format: "node,row,col[,layer];node,row,col[,layer];..."
// The form carries no dimensions, so by default the declared ones size the grid;
// xLights sizes it from the data, dropping trailing empty rows (customModelGrid "data").
function parseCompressed(compressed: string, width = 0, height = 0, depth = 0, pad = true): number[][][] {
    const nodes: [number, number, number, number][] = [];

    const nodeStrings = compressed.split(';');
    for (const n of nodeStrings) {
        if (n.trim() === '') continue;
        const nodeData = n.split(',');
        if (nodeData.length === 3) {
            nodes.push([parseInt(nodeData[0]), parseInt(nodeData[1]), parseInt(nodeData[2]), 0]);
        } else if (nodeData.length === 4) {
            nodes.push([parseInt(nodeData[0]), parseInt(nodeData[1]), parseInt(nodeData[2]), parseInt(nodeData[3])]);
        }
    }

    // ParseCompressed drops cells with a negative row, column or layer (xLights 6b2fa8cfe)
    for (let i = nodes.length - 1; i >= 0; i--) {
        if (nodes[i][1] < 0 || nodes[i][2] < 0 || nodes[i][3] < 0) nodes.splice(i, 1);
    }

    // Work out required dimensions
    let layers = 0, rows = 0, cols = 0;
    for (const n of nodes) {
        layers = Math.max(layers, n[3]);
        rows = Math.max(rows, n[1]);
        cols = Math.max(cols, n[2]);
    }

    // Create the 3D array
    const locations: number[][][] = [];
    for (let l = 0; l <= layers; l++) {
        const layerData: number[][] = [];
        for (let r = 0; r <= rows; r++) {
            const rowData: number[] = [];
            for (let c = 0; c <= cols; c++) {
                rowData.push(-1);
            }
            layerData.push(rowData);
        }
        locations.push(layerData);
    }

    // Fill in the data
    for (const n of nodes) {
        const [nodeNum, row, col, layer] = n;
        if (layer < locations.length && row < locations[layer].length && col < locations[layer][row].length) {
            locations[layer][row][col] = nodeNum;
        }
    }

    return pad ? padToDeclared(locations, width, height, depth) : locations;
}

export class CustomModel extends BaseModelClass {
    modelType: ModelType = CustomModelType;
    customWidth: number = 10;
    customHeight: number = 10;
    parm3: number = 1;  // Not used by custom model, but may be in XML
    customDepth: number = 1;
    customModel: string = "";
    customModelCompressed: string = "";
    numStrings: number = 1;
    lightsPerNode: number = 1;
    singleNode: boolean = false;

    // Dynamic string start nodes (String1, String2, etc.)
    // Key is string index (0-based), value is starting node number for that string
    stringStartNodes: Map<number, number> = new Map();

    constructor() {super();}

    getType(): string {
        return "Custom";
    }

    getProperties(): ModelProperty[] {
        return customProperties;
    }

    getNumNodes(): number {
        // Count unique non-zero values in the model
        const locations = this.parseModelData();
        const nodeSet = new Set<number>();
        for (const layer of locations) {
            for (const row of layer) {
                for (const col of row) {
                    if (col > 0) {
                        nodeSet.add(col);
                    }
                }
            }
        }
        return nodeSet.size;
    }

    getNumPhysicalStrings(): number {
        return Math.max(1, this.numStrings);
    }

    /** Highest node number appearing in the grid — xLights' GetCustomMaxChannel.
     *  This (not the distinct-node count) is what xLights sizes strings with. */
    getMaxNodeValue(): number {
        const locations = this.parseModelData();
        let maxval = 0;
        for (const layer of locations) {
            for (const row of layer) {
                for (const col of row) {
                    if (col > 0) maxval = Math.max(maxval, col);
                }
            }
        }
        return maxval;
    }

    /**
     * Multi-string custom models place each string at a start NODE inside the
     * model's single channel range: explicit `String<N>` attrs when present,
     * otherwise xLights' computed default. Per-string node counts run to the
     * next-higher start node. Mirrors CustomModel::SetStringStartChannels /
     * NodesPerString(int) — including the "starts need not be ascending" and
     * "counts need not be equal" cases the base even-split can't express.
     */
    getChannelInfo(): ModelChannelInfo {
        const strings = Math.max(1, this.numStrings); // SetNumStrings clamps to 1 (xLights 6b2fa8cfe)
        const maxval = this.getMaxNodeValue();
        if (maxval <= 0) {
            return super.getChannelInfo();
        }
        if (strings <= 1) {
            // xLights addresses custom-model nodes by node NUMBER: node N sits
            // at start + (N-1)*cpn and the model spans maxval*cpn channels
            // (CustomModel::SetStringStartChannels / InitCustomMatrix).  A grid
            // that skips a number (e.g. 1..118, 120..394) therefore leaves a
            // hole in the channel range rather than compacting — so the run
            // must cover maxval nodes, not the distinct-node count, or the
            // nodes above the gap fall off the end of the mapping.  The gaps
            // themselves are handed over as nodeNumbers.
            const info: ModelChannelInfo = { ...super.getChannelInfo(), nodesPerString: [maxval] };
            const present = new Set<number>();
            for (const layer of this.parseModelData()) {
                for (const row of layer) {
                    for (const v of row) if (v > 0) present.add(v);
                }
            }
            if (present.size < maxval) info.nodeNumbers = [...present].sort((a, b) => a - b);
            return info;
        }

        const cpn = getChannelsPerNode(this.stringType || 'RGB Nodes', this.superStringColours.size);
        // xLights: ChannelsPerString = maxval * cpn / _strings (integer),
        // default start node = (ChannelsPerString * i) / cpn + 1 (integer).
        const channelsPerString = Math.floor((maxval * cpn) / strings);
        const starts: number[] = [];
        for (let i = 0; i < strings; i++) {
            let node = this.stringStartNodes.get(i) ?? -1;
            if (node < 0) node = Math.floor((channelsPerString * i) / cpn) + 1;
            if (node > maxval) node = maxval;
            starts.push(node);
        }

        // Count = distance to the nearest higher start, last string(s) run to
        // the end of the model (CustomModel::NodesPerString(int)).
        const lowest = Math.min(...starts);
        const counts = starts.map((ss) => {
            let len = maxval - (ss - lowest);
            for (const other of starts) {
                if (other > ss && other - ss < len) len = other - ss;
            }
            return len;
        });

        return {
            name: this.name,
            startChannel: this.startChannel || '1',
            stringType: this.stringType || 'RGB Nodes',
            numStrings: strings,
            nodesPerString: counts,
            // String<N> on a custom model is always a node number — never a
            // per-string start channel, even when Advanced="1".
            advanced: false,
            stringStartChannels: new Map(),
            stringStartNodes: new Map(starts.map((node, i) => [i, node])),
            superStringColourCount: this.superStringColours.size,
        };
    }

    parseModelData(): number[][][] {
        // Either attribute may be present but degenerate (e.g. newer xLights
        // writes CustomModel="" alongside real CustomModelCompressed data);
        // prefer whichever actually contains node numbers, compressed first.
        const pad = (this.parseOptions.customModelGrid ?? 'declared') === 'declared';
        if (/\d/.test(this.customModelCompressed)) {
            return parseCompressed(this.customModelCompressed, this.customWidth, this.customHeight, this.customDepth, pad);
        }
        return parseCustomModel(this.customModel, this.customWidth, this.customHeight, this.customDepth, pad);
    }

    getNodeCoords(): GetNodeResult {
        const nodes: NodeLoc[] = [];

        const locations = this.parseModelData();

        // Defensive checks for empty/malformed data
        if (locations.length === 0 || locations[0].length === 0 || !locations[0][0] || locations[0][0].length === 0) {
            const toWorldCoords = getWorldMatrixForBoxed(this);
            const toWorld2DCoords = getWorldMatrixForBoxed(this); // No perspective for empty model
            return { toWorldCoords, toWorld2DCoords, logicalBufferWidth: 1, logicalBufferHeight: 1, logicalBufferDepth: 1, nodes };
        }

        // Parsed data dimensions - used for model/screen coordinates (matches C++)
        const depth = locations.length;
        const height = locations[0].length;
        const width = locations[0][0].length;

        // Find the maximum node number and the populated bounding box.
        // Placement follows parseOptions.customModelCentering: 'grid' centres
        // the declared grid on the position (xLights before 2026.11), 'bbox'
        // centres the populated cells (xLights 2026.11+ #6452, crazd).
        const gridCentred = (this.parseOptions.customModelCentering ?? 'grid') === 'grid';
        let maxval = 0;
        let minRow = height - 1, maxRow = 0;
        let minCol = width - 1, maxCol = 0;
        let minLayer = depth - 1, maxLayer = 0;
        for (let l = 0; l < locations.length; l++) {
            const layer = locations[l];
            for (let r = 0; r < layer.length; r++) {
                const row = layer[r];
                for (let c = 0; c < row.length; c++) {
                    const val = row[c];
                    if (val > 0) {
                        maxval = Math.max(maxval, val);
                        if (r < minRow) minRow = r;
                        if (r > maxRow) maxRow = r;
                        if (c < minCol) minCol = c;
                        if (c > maxCol) maxCol = c;
                        if (l < minLayer) minLayer = l;
                        if (l > maxLayer) maxLayer = l;
                    }
                }
            }
        }
        if (maxval === 0) {
            minRow = 0; maxRow = height - 1;
            minCol = 0; maxCol = width - 1;
            minLayer = 0; maxLayer = depth - 1;
        }
        const centerRow = (minRow + maxRow) / 2.0;
        const centerCol = (minCol + maxCol) / 2.0;
        const centerLayer = (minLayer + maxLayer) / 2.0;
        const place = (coord: NodeCoord, colIdx: number, rowIdx: number, layerIdx: number) => {
            if (gridCentred) {
                coord.modelX = colIdx - width / 2.0;
                coord.modelY = height - rowIdx - 1 - height / 2.0;
                coord.modelZ = depth - layerIdx - 1 - depth / 2.0;
            } else {
                coord.modelX = colIdx - centerCol;
                coord.modelY = centerRow - rowIdx;
                coord.modelZ = centerLayer - layerIdx;
            }
        };

        const nodemap: number[] = new Array(maxval + 1).fill(-1);

        // C++ uses two sources of truth:
        // 1. Parsed data dimensions (width, height, depth) for screen/model coordinates
        // 2. XML parm values (parm1, parm2, Depth) for buffer size
        // If customDepth is 0 (empty Depth="" in XML), use parsed data depth instead
        const parmWidth = this.customWidth;
        const parmHeight = this.customHeight;
        const parmDepth = this.customDepth > 0 ? this.customDepth : depth;

        // Populate nodes
        for (let layerIdx = 0; layerIdx < depth; layerIdx++) {
            const layer = locations[layerIdx];
            for (let rowIdx = 0; rowIdx < layer.length; rowIdx++) {
                const row = layer[rowIdx];
                for (let colIdx = 0; colIdx < row.length; colIdx++) {
                    const c = row[colIdx];
                    if (c > 0) {
                        const idx = c - 1; // index is zero-based

                        if (nodemap[idx] < 0) {
                            // New node
                            nodemap[idx] = nodes.length;
                            const nn = defNodeLoc();
                            nn.physicalNum = idx;
                            nn.logicalNum = idx;

                            const coord = defNodeCoord();
                            coord.bufX = layerIdx * width + colIdx;
                            coord.bufY = height - rowIdx - 1;
                            place(coord, colIdx, rowIdx, layerIdx);
                            nn.coords.push(coord);
                            nn.logicalX = coord.bufX;
                            nn.logicalY = coord.bufY;
                            nodes.push(nn);
                        } else {
                            // Add coord to existing node
                            const existingNode = nodes[nodemap[idx]];
                            const coord = defNodeCoord();
                            coord.bufX = layerIdx * width + colIdx;
                            coord.bufY = height - rowIdx - 1;
                            place(coord, colIdx, rowIdx, layerIdx);
                            existingNode.coords.push(coord);
                        }
                    }
                }
            }
        }

        // xLights orders nodes by number; physicalNum is then the index there
        // (it skips holes in the numbering, as the channel mapping does).
        nodes.sort((a, b) => a.physicalNum - b.physicalNum);
        nodes.forEach((n, i) => { n.physicalNum = i; });

        // C++ does: SetBufferSize(parm2, parm1 * _depth);
        // where parm2 = height, parm1 * _depth = width
        const logicalBufferWidth = this.customWidth * this.customDepth;
        const logicalBufferHeight = this.customHeight;
        const logicalBufferDepth = this.customDepth;

        // 3D world matrix (no perspective)
        const toWorldCoords = getWorldMatrixForBoxed(this);

        // 2D world matrix - apply 0.1 radian perspective tilt for models with depth > 1
        // This matches C++: if (_depth > 1) screenLocation.SetPerspective2D(0.1f);
        // Use XML parameter (customDepth) not parsed data depth
        const perspective2D = this.customDepth > 1 ? 0.1 : 0;
        const toWorld2DCoords = getWorldMatrixForBoxed(this, perspective2D);

        return {
            toWorldCoords,
            toWorld2DCoords,
            logicalBufferWidth,
            logicalBufferHeight,
            logicalBufferDepth,
            nodes,
        };
    }

    getBufferDescription(ind: EffectBufferDescriptionInput) {
        const ebdo = defEffectBufferDescriptionOutput();
        return ebdo;
    }
}

export const CustomModelType: ModelType = {
    typeName: "Custom",
    displayAs: "Custom",
    modelXmlTag: 'custommodel',
};
