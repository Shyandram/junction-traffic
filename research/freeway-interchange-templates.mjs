// G12 F1 synthetic template registry. D11 fixes the order.
import { readFileSync } from 'node:fs';
import { laneWidthRange } from './freeway-design-code.mjs';

export const INTERCHANGE_TYPES = Object.freeze([
  'diamond','trumpet','parclo_a2','cloverleaf','cloverleaf_cd','directional_y','basketweave','stack','turbine','spui','ddi','double_c'
]);

export function diamondSpec(params) {
  const { mainline, vehicle_types, crossing_station_m: station, median_width_m: median, level_separation_m: z,
    stub_length_m: stub, elements, rules, connectors: connectorDefaults, crossroad, terminal_plan } = params;
  const width = mainline.lane_width_m ?? laneWidthRange(mainline.design_speed_kph).min;
  const { half_length_m: extent, terminal_offset_m: offset, leg_inner_m: inner, leg_outer_m: outer,
    design_speed_kph, speed_limit_mps } = crossroad;
  const y = (mainline.lanes - 1) * width + (width + median) / 2;
  if (![width, median, z, station, stub, extent, offset, inner, outer].every(Number.isFinite) ||
      !(width > 0 && median >= 0 && z > 0 && station > 0 && station < mainline.length_m && stub > 0 &&
        0 < inner && inner < outer && outer < offset && offset + outer < extent)) {
    throw new Error('invalid diamond fixture placement or terminal leg extents');
  }
  const rampElements = elements.map(element => ({ ...element, ramp_length_m: stub,
    ramp_speed_limit_mps: connectorDefaults[element.id === 'x1' ? 'off' : 'on'].speed_limit_mps }));
  const carriageway = (id, x, y, heading_rad) => ({
    id, rules, placement: { x,y,z:0,heading_rad },
    params: { mainline, vehicle_types, elements: rampElements },
  });
  const carriageways = [carriageway('EB',-station,-y,0),carriageway('WB',station,y,Math.PI)];
  const surface = [];
  const addLane = (id, points, successor) => {
    surface.push({ id, points_m:points.map(([x,y]) => [x,y,z]), speed_limit_mps, design_speed_kph,
      successors:successor ? [successor] : [] });
    return id;
  };
  for (const [direction, sign, first, firstIn, firstOut, second, secondIn, secondOut] of [
    ['NB',1,'T_S','S','N','T_N','S','N'], ['SB',-1,'T_N','N','S','T_S','N','S'],
  ]) {
    const prefix = `CR-${direction}`;
    const xy = (point) => [sign * width / 2, sign * point];
    const leg = (terminal, name, role) => `${terminal}-${name}-${role}`;
    addLane(`${prefix}-in`,[xy(-extent),xy(-offset-outer)],leg(first, firstIn, 'in'));
    addLane(leg(first, firstIn, 'in'),[xy(-offset-outer),xy(-offset-inner)]);
    addLane(leg(first, firstOut, 'out'),[xy(-offset+inner),xy(-offset+outer)],`${prefix}-mid`);
    addLane(`${prefix}-mid`,[xy(-offset+outer),xy(offset-outer)],leg(second, secondIn, 'in'));
    addLane(leg(second, secondIn, 'in'),[xy(offset-outer),xy(offset-inner)]);
    addLane(leg(second, secondOut, 'out'),[xy(offset+inner),xy(offset+outer)],`${prefix}-out`);
    addLane(`${prefix}-out`,[xy(offset+outer),xy(extent)]);
  }
  const connectors = [];
  const terminals = [];
  for (const [id, side, source, outside, inside] of [
    ['T_S',-1,'EB','W','E'], ['T_N',1,'WB','E','W'],
  ]) {
    const leg = (name, role) => `${id}-${name}-${role}`;
    const crossY = side * offset;
    addLane(leg(outside,'in'),[[side*outer,crossY],[side*inner,crossY]]);
    addLane(leg(inside,'out'),[[-side*inner,crossY],[-side*outer,crossY]]);
    const turnLeft = side === -1 ? 'N' : 'S';
    const turnRight = side === -1 ? 'S' : 'N';
    const movement = (id,from_leg,to_leg) => ({ id,from_leg,to_leg });
    terminals.push({ id, at: { x:0,y:crossY,z }, legs:[
      { id:'N',heading_rad:Math.PI/2,in_lane:leg('N','in'),out_lane:leg('N','out') },
      { id:'S',heading_rad:-Math.PI/2,in_lane:leg('S','in'),out_lane:leg('S','out') },
      { id:outside,heading_rad:side===-1 ? Math.PI : 0,in_lane:leg(outside,'in'),out_lane:null },
      { id:inside,heading_rad:side===-1 ? 0 : Math.PI,in_lane:null,out_lane:leg(inside,'out') },
    ], movements:[
      movement('off_left',outside,turnLeft),
      movement('off_right',outside,turnRight),
      movement('cross_through_sb','N','S'),
      movement('cross_through_nb','S','N'),
      movement('cross_right_to_on',turnRight,inside),
      movement('cross_left_to_on',turnLeft,inside),
    ], plan:structuredClone(terminal_plan) });
    const ramp = source.toLowerCase();
    connectors.push(
      { ...connectorDefaults.off, id:`${ramp}-off`,from:{ carriageway:source,element_id:'x1' },to:{ terminal:id,leg:outside },
        turn:'reverse',emax:mainline.emax },
      { ...connectorDefaults.on, id:`${ramp}-on`,from:{ terminal:id,leg:inside },to:{ carriageway:source,element_id:'e1' },
        turn:'reverse',emax:mainline.emax },
    );
  }
  return { id:'diamond',carriageways,connectors,surface,terminals };
}

// Template 2 (plan Task 7): the trumpet. EB and WB at the base placements; the spur SP from the south along x = 0 at z 0, its inbound lane
// at x = +w/2 ending at diverge D_in and its outbound lane at x = −w/2 starting at merge M_out (F1-R8). The connectors are a_to_c (EB.x1 →
// M_out, right 90°), c_to_a (D_in → EB.e1, right 90°), the loop b_to_c (WB.x1 → M_out, right 270°) and c_to_b (D_in → WB.e1, left 90°).
// Heights come from each connector's fixture z_control (F1-R15), whose levels are 0 or level_separation_m.
const TRUMPET_CONNECTORS = Object.freeze([
  ['a_to_c', { carriageway:'EB', element_id:'x1' }, { junction:'M_out' }, 'right'],
  ['c_to_a', { junction:'D_in' }, { carriageway:'EB', element_id:'e1' }, 'right'],
  ['b_to_c', { carriageway:'WB', element_id:'x1' }, { junction:'M_out' }, 'right'],
  ['c_to_b', { junction:'D_in' }, { carriageway:'WB', element_id:'e1' }, 'left'],
]);

export function trumpetSpec(params) {
  const { mainline, vehicle_types, crossing_station_m: station, median_width_m: median, level_separation_m: z,
    stub_length_m: stub, elements, rules, connectors: table, spur } = params;
  const width = mainline.lane_width_m ?? laneWidthRange(mainline.design_speed_kph).min;
  const y = (mainline.lanes - 1) * width + (width + median) / 2;
  const { start_y_m: south, end_y_m: north, design_speed_kph, speed_limit_mps } = spur ?? {};
  if (![width, median, z, station, stub, south, north].every(Number.isFinite) ||
      !(width > 0 && median >= 0 && z > 0 && station > 0 && station < mainline.length_m && stub > 0 && south < north && north < -y)) {
    throw new Error('invalid trumpet fixture placement or spur extent');
  }
  const served = new Map(TRUMPET_CONNECTORS.flatMap(([id, from, to]) => [from, to].filter(port => port.carriageway)
    .map(port => [`${port.carriageway}.${port.element_id}`, id])));
  const carriageway = (id, x, yy, heading_rad) => {
    if (!Array.isArray(elements?.[id])) throw new Error(`trumpet fixture needs the ${id} elements`);
    const rampElements = elements[id].map(element => {
      const connector = table?.[served.get(`${id}.${element.id}`)];
      if (!connector) throw new Error(`trumpet element ${id}.${element.id} is served by no connector`);
      return { ...element, ramp_length_m: stub, ramp_speed_limit_mps: connector.speed_limit_mps };
    });
    return { id, rules, placement: { x, y:yy, z:0, heading_rad }, params: { mainline, vehicle_types, elements: rampElements } };
  };
  const lane = (id, x, from, to) => ({ id, points_m:[[x,from,0],[x,to,0]], speed_limit_mps, design_speed_kph, successors:[] });
  const connectors = TRUMPET_CONNECTORS.map(([id, from, to, turn]) => {
    const row = table?.[id];
    if (!row) throw new Error(`trumpet fixture needs connector ${id}`);
    if (row.z_control !== undefined && !row.z_control.every(([, level]) => level === 0 || level === z)) {
      throw new Error(`trumpet connector ${id} z_control levels must be 0 or level_separation_m`);
    }
    return { ...structuredClone(row), id, from:{ ...from }, to:{ ...to }, turn, emax:mainline.emax };
  });
  return {
    id:'trumpet',
    carriageways:[carriageway('EB',-station,-y,0),carriageway('WB',station,y,Math.PI)],
    surface:[lane('SP-in',width / 2,south,north),lane('SP-out',-width / 2,north,south)],
    junctions:[
      { id:'D_in', kind:'diverge', lane:'SP-in', branches:['c_to_a','c_to_b'] },
      { id:'M_out', kind:'merge', lane:'SP-out', branches:['a_to_c','b_to_c'] },
    ],
    connectors,
  };
}

// Template 3 (plan Task 8): the partial cloverleaf A2. EB carries x1 (diagonal exit), e1 (the loop entrance) and e2 (diagonal entrance);
// WB is EB turned a half turn about the origin, as is the crossroad. The crossroad is the diamond's (two one-way lanes on x = ±w/2 at z =
// level_separation_m, terminals T_S and T_N), except that each direction's lane is cut at its diverge F_S (SB, at y = −diverge_y_m) or F_N
// (NB, at y = +diverge_y_m): the lane `CR-SB-mid` ends there with two branches, the loop connector (a right turn of 270° down to the
// carriageway's e1) and the surface lane `CR-SB-low` that continues to the terminal (F1-R8). Right turns at the terminals feed e2.
const PARCLO_ROLES = Object.freeze({ x1:'off', e1:'loop', e2:'on' });

// The double-C (template group 8, plan Task 16) is the same body without the diagonal entrance e2 (`diagonal` false): two loops, and the terminals serve the off-ramp movements and the crossroad through.
function parcloSpec(params, { templateId, label, roles, diagonal }) {
  const { mainline, vehicle_types, crossing_station_m: station, median_width_m: median, level_separation_m: z,
    stub_length_m: stub, elements, rules, connectors: table, crossroad, terminal_plan } = params;
  const width = mainline.lane_width_m ?? laneWidthRange(mainline.design_speed_kph).min;
  const { half_length_m: extent, terminal_offset_m: offset, leg_inner_m: inner, leg_outer_m: outer, diverge_y_m: diverge,
    design_speed_kph, speed_limit_mps } = crossroad ?? {};
  const y = (mainline.lanes - 1) * width + (width + median) / 2;
  if (![width, median, z, station, stub, extent, offset, inner, outer, diverge].every(Number.isFinite) ||
      !(width > 0 && median >= 0 && z > 0 && station > 0 && station < mainline.length_m && stub > 0 &&
        0 < inner && inner < outer && outer < offset && offset + outer < extent && y < diverge && diverge < offset - outer)) {
    throw new Error(`invalid ${label} fixture placement, diverge position or terminal leg extents`);
  }
  for (const id of Object.keys(roles)) {
    if (!elements?.some(element => element.id === id) || !table?.[roles[id]]) throw new Error(`${label} fixture needs element ${id} and connector ${roles[id]}`);
  }
  const rampElements = elements.map(element => {
    const row = table[roles[element.id]];
    if (!row) throw new Error(`${label} element ${element.id} is served by no connector`);
    return { ...element, ramp_length_m: stub, ramp_speed_limit_mps: row.speed_limit_mps };
  });
  const carriageway = (id, x, yy, heading_rad) => ({
    id, rules, placement: { x, y:yy, z:0, heading_rad }, params: { mainline, vehicle_types, elements: rampElements },
  });
  const surface = [];
  const addLane = (id, points, successors = []) => {
    surface.push({ id, points_m:points.map(([x,yy]) => [x,yy,z]), speed_limit_mps, design_speed_kph, successors });
    return id;
  };
  const junctions = [];
  for (const [direction, sign, first, firstIn, firstOut, second, secondIn, secondOut, gore, split, loop] of [
    ['NB',1,'T_S','S','N','T_N','S','N','F_N','high','wb-e1'], ['SB',-1,'T_N','N','S','T_S','N','S','F_S','low','eb-e1'],
  ]) {
    const prefix = `CR-${direction}`;
    const xy = (point) => [sign * width / 2, sign * point];
    const leg = (terminal, name, role) => `${terminal}-${name}-${role}`;
    addLane(`${prefix}-in`,[xy(-extent),xy(-offset-outer)],[leg(first, firstIn, 'in')]);
    addLane(leg(first, firstIn, 'in'),[xy(-offset-outer),xy(-offset-inner)]);
    addLane(leg(first, firstOut, 'out'),[xy(-offset+inner),xy(-offset+outer)],[`${prefix}-mid`]);
    addLane(`${prefix}-mid`,[xy(-offset+outer),xy(diverge)],[`${prefix}-${split}`]);
    addLane(`${prefix}-${split}`,[xy(diverge),xy(offset-outer)],[leg(second, secondIn, 'in')]);
    addLane(leg(second, secondIn, 'in'),[xy(offset-outer),xy(offset-inner)]);
    addLane(leg(second, secondOut, 'out'),[xy(offset+inner),xy(offset+outer)],[`${prefix}-out`]);
    addLane(`${prefix}-out`,[xy(offset+outer),xy(extent)]);
    junctions.push({ id:gore, kind:'diverge', lane:`${prefix}-mid`, branches:[loop,`${prefix}-${split}`] });
  }
  const connectors = [];
  const terminals = [];
  for (const [id, side, source, outside, inside] of [
    ['T_S',-1,'EB','W','E'], ['T_N',1,'WB','E','W'],
  ]) {
    const leg = (name, role) => `${id}-${name}-${role}`;
    const crossY = side * offset;
    addLane(leg(outside,'in'),[[side*outer,crossY],[side*inner,crossY]]);
    if (diagonal) addLane(leg(inside,'out'),[[-side*inner,crossY],[-side*outer,crossY]]);
    const turnLeft = side === -1 ? 'N' : 'S';
    const turnRight = side === -1 ? 'S' : 'N';
    const movement = (movementId,from_leg,to_leg) => ({ id:movementId,from_leg,to_leg });
    terminals.push({ id, at: { x:0,y:crossY,z }, legs:[
      { id:'N',heading_rad:Math.PI/2,in_lane:leg('N','in'),out_lane:leg('N','out') },
      { id:'S',heading_rad:-Math.PI/2,in_lane:leg('S','in'),out_lane:leg('S','out') },
      { id:outside,heading_rad:side===-1 ? Math.PI : 0,in_lane:leg(outside,'in'),out_lane:null },
      ...(diagonal ? [{ id:inside,heading_rad:side===-1 ? 0 : Math.PI,in_lane:null,out_lane:leg(inside,'out') }] : []),
    ], movements:[
      movement('off_left',outside,turnLeft),
      movement('off_right',outside,turnRight),
      movement('cross_through_sb','N','S'),
      movement('cross_through_nb','S','N'),
      ...(diagonal ? [movement('cross_right_to_e2',turnRight,inside)] : []),
    ], plan:structuredClone(terminal_plan) });
    const ramp = source.toLowerCase();
    connectors.push(
      { ...table.off, id:`${ramp}-off`,from:{ carriageway:source,element_id:'x1' },to:{ terminal:id,leg:outside },
        turn:'reverse',emax:mainline.emax },
      ...(diagonal ? [{ ...table.on, id:`${ramp}-e2`,from:{ terminal:id,leg:inside },to:{ carriageway:source,element_id:'e2' },
        turn:'reverse',emax:mainline.emax }] : []),
      { ...table.loop, id:`${ramp}-e1`,from:{ junction:source === 'EB' ? 'F_S' : 'F_N' },to:{ carriageway:source,element_id:'e1' },
        turn:'right',emax:mainline.emax },
    );
  }
  return { id:templateId,carriageways:[carriageway('EB',-station,-y,0),carriageway('WB',station,y,Math.PI)],
    connectors,surface,terminals,junctions };
}

export const parcloA2Spec = (params) => parcloSpec(params,{ templateId:'parclo_a2',label:'parclo A2',roles:PARCLO_ROLES,diagonal:true });
export const doubleCSpec = (params) => parcloSpec(params,{ templateId:'double_c',label:'double-C',roles:Object.freeze({ x1:'off', e1:'loop' }),diagonal:false });

// Templates 4 and 5 (plan Task 10): the system cloverleaf, without and with a collector-distributor (CD) road. Four carriageways EB, SB, WB
// and NB are quarter turns of one another about the crossing: EB at (−station, −y) heading 0, SB, WB and NB the same placement turned by
// −90°, 180° and +90°. EB and WB are at z 0, NB and SB at level_separation_m (the crossing is a two-level bridge). Every
// carriageway carries x1 (outer exit), e1 (loop entrance), x2 (loop exit) and e2 (outer entrance), so the movement table is one pattern
// rotated: the right turn C.x1 → R.e2 (R the next carriageway clockwise, EB → SB → WB → NB → EB) and the left turn, a right 270° loop,
// C.x2 → P.e1 (P the previous one). The weave of each carriageway joins its e1 and x2 (F1-R5).
const CLOVER_RING = Object.freeze([['EB',0,0],['SB',-1,1],['WB',2,0],['NB',1,1]]); // id, quarter turns, upper level
const QUARTER = Object.freeze([[1,0],[0,1],[-1,0],[0,-1]]);

function ringPlacement([, turns, upper], x, y, z) {
  const [c, s] = QUARTER[((turns % 4) + 4) % 4];
  return { x:x * c - y * s + 0, y:x * s + y * c + 0, z:upper ? z : 0, heading_rad:turns * Math.PI / 2 };
}

// The eight cloverleaf movements: [id, from carriageway, from element, to carriageway, to element, turn].
function cloverMovements(prefix = '') {
  return CLOVER_RING.flatMap(([id], i) => {
    const next = CLOVER_RING[(i + 1) % 4][0], previous = CLOVER_RING[(i + 3) % 4][0];
    const name = (a, b) => `${prefix}${a.toLowerCase()}_to_${b.toLowerCase()}`;
    return [[name(id, next), id, 'x1', next, 'e2', 'right'], [name(id, previous), id, 'x2', previous, 'e1', 'right']];
  });
}

function cloverElements(elements, carriageway, movements, table, stub, label) {
  if (!Array.isArray(elements)) throw new Error(`${label} fixture needs an elements list`);
  return elements.map(element => {
    const served = movements.find(([, fromId, fromElement, toId, toElement]) =>
      (fromId === carriageway && fromElement === element.id) || (toId === carriageway && toElement === element.id));
    if (!served) throw new Error(`${label} element ${carriageway}.${element.id} is served by no connector`);
    const row = table?.[served[0]];
    if (!row) throw new Error(`${label} fixture needs connector ${served[0]}`);
    return { ...element, ramp_length_m:stub, ramp_speed_limit_mps:row.speed_limit_mps };
  });
}

function cloverConnector(table, [id, fromId, fromElement, toId, toElement, turn], z, emax, label, ports = {}) {
  const row = table?.[id];
  if (!row) throw new Error(`${label} fixture needs connector ${id}`);
  if (row.z_control !== undefined && !row.z_control.every(([, level]) => level === 0 || level === z)) {
    throw new Error(`${label} connector ${id} z_control levels must be 0 or level_separation_m`);
  }
  return { ...structuredClone(row), id, from:ports.from ?? { carriageway:fromId, element_id:fromElement },
    to:ports.to ?? { carriageway:toId, element_id:toElement }, turn, emax };
}

function cloverBase(params, label) {
  const { mainline, crossing_station_m: station, median_width_m: median, level_separation_m: z, stub_length_m: stub } = params;
  const width = mainline.lane_width_m ?? laneWidthRange(mainline.design_speed_kph).min;
  const y = (mainline.lanes - 1) * width + (width + median) / 2;
  if (![width, median, z, station, stub].every(Number.isFinite) ||
      !(width > 0 && median >= 0 && z > 0 && station > 0 && station < mainline.length_m && stub > 0 && station * 2 === mainline.length_m)) {
    throw new Error(`invalid ${label} fixture placement`);
  }
  return { width, y, station, z, stub };
}

export function cloverleafSpec(params) {
  const { mainline, vehicle_types, elements, rules, connectors: table } = params;
  const { y, station, z, stub } = cloverBase(params, 'cloverleaf');
  const movements = cloverMovements();
  return {
    id:'cloverleaf',
    carriageways:CLOVER_RING.map(row => ({ id:row[0], rules, placement:ringPlacement(row, -station, -y, z),
      params:{ mainline, vehicle_types, elements:cloverElements(elements, row[0], movements, table, stub, 'cloverleaf') } })),
    connectors:movements.map(movement => cloverConnector(table, movement, z, mainline.emax, 'cloverleaf')),
  };
}

// Template 5: each carriageway gains a one-lane CD road (Vd cd.mainline.design_speed_kph) cd.offset_m outside its lane 0, cd.mainline.length_m
// long and centred on the crossing, at its parent's level. The mainline keeps only xc (exit_parallel, cd_road) and ec (entrance_parallel,
// cd_road); the CD road carries the cloverleaf's four elements and its eight movements (connector ids prefixed `cd_`), and the level reverse
// curves `<c>_xc` (xc stub end → CD start) and `<c>_ec` (CD end → ec stub start) join it to its mainline (F1-R16 reverse curves).
export function cloverleafCdSpec(params) {
  const { mainline, vehicle_types, elements, rules, connectors: table, cd } = params;
  const { y, station, z, stub } = cloverBase(params, 'cloverleaf CD');
  const { mainline: cdMainline, offset_m: offset, elements: cdElements } = cd ?? {};
  if (!cdMainline || !Number.isFinite(offset) || !(offset > 0) || !(cdMainline.length_m < mainline.length_m)) {
    throw new Error('invalid cloverleaf CD fixture CD road extent');
  }
  const movements = cloverMovements('cd_');
  const rampTable = Object.fromEntries(CLOVER_RING.flatMap(([id]) => ['xc','ec'].map(name => [`${id}:${name}`, table?.[`${id.toLowerCase()}_${name}`]])));
  const mainElements = (id) => elements.map(element => {
    const row = rampTable[`${id}:${element.id}`];
    if (!row) throw new Error(`cloverleaf CD fixture needs connector ${id.toLowerCase()}_${element.id}`);
    return { ...element, ramp_length_m:stub, ramp_speed_limit_mps:row.speed_limit_mps };
  });
  const carriageways = CLOVER_RING.map(row => ({ id:row[0], rules, placement:ringPlacement(row, -station, -y, z),
    params:{ mainline, vehicle_types, elements:mainElements(row[0]) } }));
  const cdCarriageways = CLOVER_RING.map(row => ({ id:`CD_${row[0]}`, rules, placement:ringPlacement(row, -cdMainline.length_m / 2, -y - offset, z),
    params:{ mainline:cdMainline, vehicle_types, elements:cloverElements(cdElements, row[0], movements, table, stub, 'cloverleaf CD') } }));
  const connectors = [
    ...CLOVER_RING.flatMap(([id]) => [
      cloverConnector(table, [`${id.toLowerCase()}_xc`, id, 'xc', `CD_${id}`, null, 'reverse'], z, mainline.emax, 'cloverleaf CD',
        { from:{ carriageway:id, element_id:'xc' }, to:{ connector:`CD_${id}-through-0`, end:'start' } }),
      cloverConnector(table, [`${id.toLowerCase()}_ec`, `CD_${id}`, null, id, 'ec', 'reverse'], z, mainline.emax, 'cloverleaf CD',
        { from:{ connector:`CD_${id}-through-0`, end:'end' }, to:{ carriageway:id, element_id:'ec' } }),
    ]),
    ...movements.map(movement => cloverConnector(table, movement, z, cdMainline.emax ?? mainline.emax, 'cloverleaf CD',
      { from:{ carriageway:`CD_${movement[1]}`, element_id:movement[2] }, to:{ carriageway:`CD_${movement[3]}`, element_id:movement[4] } })),
  ];
  return { id:'cloverleaf_cd', carriageways:[...carriageways, ...cdCarriageways], connectors };
}

// Template 5 (plan Task 11): the directional Y. EB carries the left exit xL and the left entrance eL (F1-R6); WB the right exit xR and the right
// entrance eR; both are the diamond's base placements (a median wide enough for a left added lane). The branch freeway runs north on x = 0 at
// level_separation_m: BR-in on x = -w/2 heading south to the diverge D_br, BR-out on x = +w/2 heading north from the merge M_br (F1-R8). The
// four connectors: eb_to_br (EB.xL to M_br, a left turn over WB), wb_to_br (WB.xR to M_br, a right turn), br_to_eb (D_br branch 1 to EB.eL, a left
// turn over WB) and br_to_wb (D_br branch 2 to WB.eR, a right turn). F1-C14: the first M_br branch (the one that converges, from the right) is
// wb_to_br, which arrives from the right. F1-C15: eb_to_br and br_to_eb cross, so the Y is a three-level structure and this template alone accepts
// z_control levels 0, level_separation_m and twice it; the fixture raises eb_to_br over br_to_eb. Heights come from each connector's z_control.
const Y_CONNECTORS = Object.freeze([
  ['eb_to_br', { carriageway:'EB', element_id:'xL' }, { junction:'M_br' }, 'left'],
  ['wb_to_br', { carriageway:'WB', element_id:'xR' }, { junction:'M_br' }, 'right'],
  ['br_to_eb', { junction:'D_br' }, { carriageway:'EB', element_id:'eL' }, 'left'],
  ['br_to_wb', { junction:'D_br' }, { carriageway:'WB', element_id:'eR' }, 'right'],
]);

export function directionalYSpec(params) {
  const { mainline, vehicle_types, crossing_station_m: station, median_width_m: median, level_separation_m: z,
    stub_length_m: stub, elements, rules, connectors: table, branch } = params;
  const width = mainline.lane_width_m ?? laneWidthRange(mainline.design_speed_kph).min;
  const y = (mainline.lanes - 1) * width + (width + median) / 2;
  const { diverge_y_m: diverge, merge_y_m: merge, in_start_y_m: start, out_end_y_m: end, design_speed_kph, speed_limit_mps } = branch ?? {};
  if (![width, median, z, station, stub, diverge, merge, start, end].every(Number.isFinite) ||
      !(width > 0 && median >= 0 && z > 0 && station > 0 && station < mainline.length_m && stub > 0 && y < diverge && diverge < start &&
        y < merge && merge < end)) {
    throw new Error('invalid directional Y fixture placement or branch extent');
  }
  const served = new Map(Y_CONNECTORS.flatMap(([id, from, to]) => [from, to].filter(port => port.carriageway)
    .map(port => [`${port.carriageway}.${port.element_id}`, id])));
  const carriageway = (id, x, yy, heading_rad) => {
    if (!Array.isArray(elements?.[id])) throw new Error(`directional Y fixture needs the ${id} elements`);
    const rampElements = elements[id].map(element => {
      const connector = table?.[served.get(`${id}.${element.id}`)];
      if (!connector) throw new Error(`directional Y element ${id}.${element.id} is served by no connector`);
      return { ...element, ramp_length_m:stub, ramp_speed_limit_mps:connector.speed_limit_mps };
    });
    return { id, rules, placement:{ x, y:yy, z:0, heading_rad }, params:{ mainline, vehicle_types, elements:rampElements } };
  };
  const lane = (id, x, from, to) => ({ id, points_m:[[x,from,z],[x,to,z]], speed_limit_mps, design_speed_kph, successors:[] });
  const connectors = Y_CONNECTORS.map(([id, from, to, turn]) => {
    const row = table?.[id];
    if (!row) throw new Error(`directional Y fixture needs connector ${id}`);
    if (row.z_control !== undefined && !row.z_control.every(([, level]) => level === 0 || level === z || level === 2 * z)) {
      throw new Error(`directional Y connector ${id} z_control levels must be 0, level_separation_m or twice it`);
    }
    return { ...structuredClone(row), id, from:{ ...from }, to:{ ...to }, turn, emax:mainline.emax };
  });
  return {
    id:'directional_y',
    carriageways:[carriageway('EB',-station,-y,0),carriageway('WB',station,y,Math.PI)],
    surface:[lane('BR-in',-width / 2,start,diverge),lane('BR-out',width / 2,merge,end)],
    junctions:[
      { id:'D_br', kind:'diverge', lane:'BR-in', branches:['br_to_eb','br_to_wb'] },
      { id:'M_br', kind:'merge', lane:'BR-out', branches:['wb_to_br','eb_to_br'] },
    ],
    connectors,
  };
}

// Template 6 (plan Task 12): the basketweave. One direction pair is built [選擇]: EB (the diamond's base placement) and the one-lane frontage
// road FR on y = frontage.y_m at z 0. FR is FR-in (start to the diverge D_F), FR-mid (D_F to the merge M_F, the surface branch of both
// junctions) and FR-out (from M_F). ml_to_fr (EB.x1 to M_F, a reverse curve) is the second branch of M_F; fr_to_ml (D_F to EB.e1, a reverse
// curve) a branch of D_F. The two connectors cross: the braid. Heights come from each connector's fixture z_control (F1-R15), whose levels
// are 0 or level_separation_m.
const BASKET_CONNECTORS = Object.freeze([
  ['ml_to_fr', { carriageway:'EB', element_id:'x1' }, { junction:'M_F' }],
  ['fr_to_ml', { junction:'D_F' }, { carriageway:'EB', element_id:'e1' }],
]);

export function basketweaveSpec(params) {
  const { mainline, vehicle_types, crossing_station_m: station, median_width_m: median, level_separation_m: z,
    stub_length_m: stub, elements, rules, connectors: table, frontage } = params;
  const width = mainline.lane_width_m ?? laneWidthRange(mainline.design_speed_kph).min;
  const y = (mainline.lanes - 1) * width + (width + median) / 2;
  const { y_m: frontY, start_x_m: start, end_x_m: end, diverge_x_m: diverge, merge_x_m: merge, design_speed_kph, speed_limit_mps } = frontage ?? {};
  if (![width, median, z, station, stub, frontY, start, end, diverge, merge].every(Number.isFinite) ||
      !(width > 0 && median >= 0 && z > 0 && station > 0 && station < mainline.length_m && stub > 0 && frontY < -y &&
        start < diverge && diverge < merge && merge < end)) {
    throw new Error('invalid basketweave fixture placement or frontage extent');
  }
  const served = new Map(BASKET_CONNECTORS.flatMap(([id, from, to]) => [from, to].filter(port => port.carriageway)
    .map(port => [`${port.carriageway}.${port.element_id}`, id])));
  if (!Array.isArray(elements?.EB)) throw new Error('basketweave fixture needs the EB elements');
  const rampElements = elements.EB.map(element => {
    const connector = table?.[served.get(`EB.${element.id}`)];
    if (!connector) throw new Error(`basketweave element EB.${element.id} is served by no connector`);
    return { ...element, ramp_length_m:stub, ramp_speed_limit_mps:connector.speed_limit_mps };
  });
  const lane = (id, from, to, successors) => ({ id, points_m:[[from,frontY,0],[to,frontY,0]], speed_limit_mps, design_speed_kph, successors });
  const connectors = BASKET_CONNECTORS.map(([id, from, to]) => {
    const row = table?.[id];
    if (!row) throw new Error(`basketweave fixture needs connector ${id}`);
    if (row.z_control !== undefined && !row.z_control.every(([, level]) => level === 0 || level === z)) {
      throw new Error(`basketweave connector ${id} z_control levels must be 0 or level_separation_m`);
    }
    return { ...structuredClone(row), id, from:{ ...from }, to:{ ...to }, turn:'reverse', emax:mainline.emax };
  });
  return {
    id:'basketweave',
    carriageways:[{ id:'EB', rules, placement:{ x:-station, y:-y, z:0, heading_rad:0 }, params:{ mainline, vehicle_types, elements:rampElements } }],
    surface:[lane('FR-in',start,diverge,['FR-mid']),lane('FR-mid',diverge,merge,['FR-out']),lane('FR-out',merge,end,[])],
    junctions:[
      { id:'D_F', kind:'diverge', lane:'FR-in', branches:['fr_to_ml','FR-mid'] },
      { id:'M_F', kind:'merge', lane:'FR-out', branches:['FR-mid','ml_to_fr'], convergence_side:'left' },
    ],
    connectors,
  };
}

// Templates 7 and 8 (plan Task 15): the stack and the turbine. Four 3,800 m carriageways EB, SB, WB and NB are the cloverleaf's ring (quarter turns of one
// another about the crossing at station 1,900; EB and WB at z 0, NB and SB at level_separation_m). Each carries a two-lane exit x1 (stub 120 m, shift curve
// R 1,000) and a two-lane entrance e1 (stub 50 m). A ramp lane feeds one one-lane connector: the outer lane (lane_index 0) takes the right turn to the next
// carriageway clockwise (a right 90° fillet) and the inner lane (lane_index 1) the left turn to the previous one. The stack's left turn is a direct left 90°
// fillet through the centre; the turbine's is a right 30° fillet to a via pose (`left_via`, given for EB → NB and rotated with the carriageway) and then a left
// 120° fillet. Heights come from each connector's fixture z_control. The brief's stack levels (0, 7, 14, 21) and the turbine's height tables are plan-given:
// stackSpec accepts z_control levels that are multiples of level_separation_m up to three times it, and turbineSpec any height from 0 to twice it; every
// other template's check is unchanged (F1-C15 pattern). 待簽核: the turbine's [0, 2·level_separation_m] guard.
function stackMovements() {
  return CLOVER_RING.flatMap(([id], i) => {
    const next = CLOVER_RING[(i + 1) % 4][0], previous = CLOVER_RING[(i + 3) % 4][0];
    const name = (a, b) => `${a.toLowerCase()}_to_${b.toLowerCase()}`;
    return [[name(id, next), id, 'x1', next, 'e1', 'right', 0], [name(id, previous), id, 'x1', previous, 'e1', 'left', 1]];
  });
}

function stackBase(params, label) {
  const { mainline, vehicle_types, elements, rules, connectors: table } = params;
  // cloverBase checks the placement; the stack's stubs are per element (ramp_length_m), so its stub_length_m check gets a placeholder positive value.
  const { y, station, z } = cloverBase({ ...params, stub_length_m: 1 }, label);
  if (!Array.isArray(elements)) throw new Error(`${label} fixture needs an elements list`);
  const movements = stackMovements();
  const rampElements = elements.map(element => {
    const served = movements.filter(([, fromId, fromElement, toId, toElement]) =>
      (fromId === 'EB' && fromElement === element.id) || (toId === 'EB' && toElement === element.id));
    if (!served.length) throw new Error(`${label} element ${element.id} is served by no connector`);
    const speeds = served.map(([id]) => {
      if (!table?.[id]) throw new Error(`${label} fixture needs connector ${id}`);
      return table[id].speed_limit_mps;
    });
    if (new Set(speeds).size !== 1) throw new Error(`${label} element ${element.id} is served by connectors with different speed limits`);
    if (!(Number.isFinite(element.ramp_length_m) && element.ramp_length_m > 0)) throw new Error(`${label} element ${element.id} needs ramp_length_m`);
    return { ...element, ramp_speed_limit_mps:speeds[0] };
  });
  const carriageways = CLOVER_RING.map(row => ({ id:row[0], rules, placement:ringPlacement(row, -station, -y, z),
    params:{ mainline, vehicle_types, elements:rampElements } }));
  return { movements, carriageways, z, table, emax:mainline.emax };
}

function stackConnector(base, [id, fromId, fromElement, toId, toElement, turn, lane], label, levelsOk, levelsMessage, via) {
  const row = base.table[id];
  if (row.z_control !== undefined && !row.z_control.every(([, level]) => levelsOk(level))) {
    throw new Error(`${label} connector ${id} z_control levels must be ${levelsMessage}`);
  }
  return { ...structuredClone(row), id, from:{ carriageway:fromId, element_id:fromElement, lane_index:lane },
    to:{ carriageway:toId, element_id:toElement, lane_index:lane }, turn, emax:base.emax, ...(via && { via }) };
}

export function stackSpec(params) {
  const base = stackBase(params, 'stack');
  const { z } = base;
  const levels = [0, 1, 2, 3].map(k => k * z);
  return { id:'stack', carriageways:base.carriageways, connectors:base.movements.map(movement => stackConnector(base, movement, 'stack',
    level => levels.includes(level), `${levels.slice(0, -1).join(', ')} or ${levels.at(-1)} (multiples of level_separation_m up to three times it)`)) };
}

export function turbineSpec(params) {
  const base = stackBase(params, 'turbine');
  const { z } = base;
  const { x, y, heading_rad: heading, turn = 'right' } = params.left_via ?? {};
  if (![x, y, heading].every(Number.isFinite)) throw new Error('turbine fixture needs left_via { x, y, heading_rad } for EB → NB');
  const turns = new Map(CLOVER_RING.map(([id, quarter]) => [id, quarter]));
  const connectors = base.movements.map(movement => {
    let via;
    if (movement[5] === 'left') { // rotate the EB → NB via pose with the starting carriageway (position and heading together)
      const quarter = turns.get(movement[1]), [c, s] = QUARTER[((quarter % 4) + 4) % 4];
      // The via pose's z is the starting carriageway's level; heights come from z_control, not from the via.
      via = [{ x:x * c - y * s, y:x * s + y * c, z:base.carriageways.find(row => row.id === movement[1]).placement.z, heading_rad:heading + quarter * Math.PI / 2, turn }];
    }
    return stackConnector(base, movement, 'turbine', level => Number.isFinite(level) && level >= 0 && level <= 2 * z,
      '0 to twice level_separation_m', via);
  });
  return { id:'turbine', carriageways:base.carriageways, connectors };
}

// Template group 8 (plan Task 16, F1-R18, user decision U2): the SPUI, the DDI and the double-C (the last is parcloSpec above). Each uses the diamond's carriageways and elements
// (the double-C the partial cloverleaf A2's, without e2) and protected-only fixed-time terminals (F1-R10). Every fixture value is in
// research/g12-interchanges/<type>.json with its source and 待簽核 notes.
function surfaceBase(params, label, { terminalOffset = false } = {}) {
  const { mainline, vehicle_types, crossing_station_m: station, median_width_m: median, level_separation_m: z, stub_length_m: stub, elements, rules,
    connectors: table, crossroad } = params;
  const width = mainline.lane_width_m ?? laneWidthRange(mainline.design_speed_kph).min;
  const { half_length_m: extent, terminal_offset_m: offset, leg_inner_m: inner, leg_outer_m: outer, design_speed_kph, speed_limit_mps } = crossroad ?? {};
  const y = (mainline.lanes - 1) * width + (width + median) / 2;
  const terminalFits = terminalOffset ? Number.isFinite(offset) && outer < offset && offset + outer < extent : outer < extent;
  if (![width, median, z, station, stub, extent, inner, outer].every(Number.isFinite) ||
      !(width > 0 && median >= 0 && z > 0 && station > 0 && station < mainline.length_m && stub > 0 && 0 < inner && inner < outer && terminalFits)) {
    throw new Error(`invalid ${label} fixture placement or terminal leg extents`);
  }
  for (const key of ['off', 'on']) if (!table?.[key]) throw new Error(`${label} fixture needs the ${key} connector row`);
  const rampElements = elements.map(element => ({ ...element, ramp_length_m: stub,
    ramp_speed_limit_mps: table[element.id === 'x1' ? 'off' : 'on'].speed_limit_mps }));
  const carriageway = (id, x, yy, heading_rad) => ({ id, rules, placement: { x, y: yy, z: 0, heading_rad },
    params: { mainline, vehicle_types, elements: rampElements } });
  const surface = [];
  const addLane = (id, points, successors = []) => {
    surface.push({ id, points_m: points.map(([x, yy]) => [x, yy, z]), speed_limit_mps, design_speed_kph, successors });
    return id;
  };
  const connector = (key, id, from, to) => {
    const row = table[key];
    if (row.z_control !== undefined && !row.z_control.every(([, level]) => level === 0 || level === z)) {
      throw new Error(`${label} connector ${id} z_control levels must be 0 or level_separation_m`);
    }
    return { ...structuredClone(row), id, from, to, turn: 'reverse', emax: mainline.emax };
  };
  return { width, y, station, z, extent, offset, inner, outer, mainline, table, addLane, connector, surface,
    carriageways: [carriageway('EB', -station, -y, 0), carriageway('WB', station, y, Math.PI)] };
}

const surfaceMovement = (id, from_leg, to_leg) => ({ id, from_leg, to_leg });

// The SPUI: one terminal T_C at (0, 0, level_separation_m) over the freeway. The crossroad runs on x = ±w/2 (NB east, SB west) with the diamond's
// legs (inner and outer distances from the terminal); the ramp legs W and E each carry an in lane and an out lane, on y = −w/2 and y = +w/2 for W (heading
// east in, west out) and the half turn of them for E. Connectors: eb-off (EB.x1 to the W in lane), wb-off (WB.x1 to the E in lane), eb-on (E out lane to
// EB.e1), wb-on (W out lane to WB.e1), each a reverse curve; they climb or fall over the freeway lanes by their fixture z_control (F1-R15).
export function spuiSpec(params) {
  const base = surfaceBase(params, 'SPUI');
  const { width, z, extent, inner, outer, addLane, connector } = base;
  const w2 = width / 2;
  addLane('CR-NB-in', [[w2, -extent], [w2, -outer]], ['T_C-S-in']);
  addLane('T_C-S-in', [[w2, -outer], [w2, -inner]]);
  addLane('T_C-N-out', [[w2, inner], [w2, outer]], ['CR-NB-out']);
  addLane('CR-NB-out', [[w2, outer], [w2, extent]]);
  addLane('CR-SB-in', [[-w2, extent], [-w2, outer]], ['T_C-N-in']);
  addLane('T_C-N-in', [[-w2, outer], [-w2, inner]]);
  addLane('T_C-S-out', [[-w2, -inner], [-w2, -outer]], ['CR-SB-out']);
  addLane('CR-SB-out', [[-w2, -outer], [-w2, -extent]]);
  addLane('T_C-W-in', [[-outer, -w2], [-inner, -w2]]);
  addLane('T_C-W-out', [[-inner, w2], [-outer, w2]]);
  addLane('T_C-E-in', [[outer, w2], [inner, w2]]);
  addLane('T_C-E-out', [[inner, -w2], [outer, -w2]]);
  const leg = (id, heading_rad) => ({ id, heading_rad, in_lane: `T_C-${id}-in`, out_lane: `T_C-${id}-out` });
  const terminals = [{ id: 'T_C', at: { x: 0, y: 0, z },
    legs: [leg('N', Math.PI / 2), leg('S', -Math.PI / 2), leg('W', Math.PI), leg('E', 0)],
    movements: [
      surfaceMovement('cross_through_nb', 'S', 'N'), surfaceMovement('cross_through_sb', 'N', 'S'),
      surfaceMovement('cross_right_nb', 'S', 'E'), surfaceMovement('cross_right_sb', 'N', 'W'),
      surfaceMovement('cross_left_nb', 'S', 'W'), surfaceMovement('cross_left_sb', 'N', 'E'),
      surfaceMovement('off_left_eb', 'W', 'N'), surfaceMovement('off_right_eb', 'W', 'S'),
      surfaceMovement('off_left_wb', 'E', 'S'), surfaceMovement('off_right_wb', 'E', 'N')],
    plan: structuredClone(params.terminal_plan) }];
  const connectors = [
    connector('off', 'eb-off', { carriageway: 'EB', element_id: 'x1' }, { terminal: 'T_C', leg: 'W' }),
    connector('on', 'eb-on', { terminal: 'T_C', leg: 'E' }, { carriageway: 'EB', element_id: 'e1' }),
    connector('off', 'wb-off', { carriageway: 'WB', element_id: 'x1' }, { terminal: 'T_C', leg: 'E' }),
    connector('on', 'wb-on', { terminal: 'T_C', leg: 'W' }, { carriageway: 'WB', element_id: 'e1' }),
  ];
  return { id: 'spui', carriageways: base.carriageways, connectors, surface: base.surface, terminals };
}

// The DDI: crossover terminals T_W at (0, −terminal_offset_m, level_separation_m) (EB's ramps) and T_E at (0, +terminal_offset_m, ...) (WB's). Outside
// the terminals the crossroad drives on the right (NB on x = +w/2); between them NB runs at x = −w/2 and SB at x = +w/2, so each terminal crosses the two
// directions over (S in to N out, N in to S out; the two paths cross, one phase each). The diamond's ramp legs (W in at T_W, E out; E in at T_E, W out).
export function ddiSpec(params) {
  const base = surfaceBase(params, 'DDI', { terminalOffset: true });
  const { width, z, extent, offset, inner, outer, addLane, connector } = base;
  const w2 = width / 2;
  addLane('CR-NB-in', [[w2, -extent], [w2, -offset - outer]], ['T_W-S-in']);
  addLane('T_W-S-in', [[w2, -offset - outer], [w2, -offset - inner]]);
  addLane('T_W-N-out', [[-w2, -offset + inner], [-w2, -offset + outer]], ['CR-NB-mid']);
  addLane('CR-NB-mid', [[-w2, -offset + outer], [-w2, offset - outer]], ['T_E-S-in']);
  addLane('T_E-S-in', [[-w2, offset - outer], [-w2, offset - inner]]);
  addLane('T_E-N-out', [[w2, offset + inner], [w2, offset + outer]], ['CR-NB-out']);
  addLane('CR-NB-out', [[w2, offset + outer], [w2, extent]]);
  addLane('CR-SB-in', [[-w2, extent], [-w2, offset + outer]], ['T_E-N-in']);
  addLane('T_E-N-in', [[-w2, offset + outer], [-w2, offset + inner]]);
  addLane('T_E-S-out', [[w2, offset - inner], [w2, offset - outer]], ['CR-SB-mid']);
  addLane('CR-SB-mid', [[w2, offset - outer], [w2, -offset + outer]], ['T_W-N-in']);
  addLane('T_W-N-in', [[w2, -offset + outer], [w2, -offset + inner]]);
  addLane('T_W-S-out', [[-w2, -offset - inner], [-w2, -offset - outer]], ['CR-SB-out']);
  addLane('CR-SB-out', [[-w2, -offset - outer], [-w2, -extent]]);
  const connectors = [];
  const terminals = [];
  for (const [id, side, source, outside, inside] of [['T_W', -1, 'EB', 'W', 'E'], ['T_E', 1, 'WB', 'E', 'W']]) {
    const leg = (name, role) => `${id}-${name}-${role}`;
    const crossY = side * offset;
    addLane(leg(outside, 'in'), [[side * outer, crossY], [side * inner, crossY]]);
    addLane(leg(inside, 'out'), [[-side * inner, crossY], [-side * outer, crossY]]);
    const turnLeft = side === -1 ? 'N' : 'S';
    const turnRight = side === -1 ? 'S' : 'N';
    const plan = params.terminal_plans?.[id];
    if (!plan) throw new Error(`DDI fixture needs terminal_plans.${id}`);
    terminals.push({ id, at: { x: 0, y: crossY, z }, legs: [
      { id: 'N', heading_rad: Math.PI / 2, in_lane: leg('N', 'in'), out_lane: leg('N', 'out') },
      { id: 'S', heading_rad: -Math.PI / 2, in_lane: leg('S', 'in'), out_lane: leg('S', 'out') },
      { id: outside, heading_rad: side === -1 ? Math.PI : 0, in_lane: leg(outside, 'in'), out_lane: null },
      { id: inside, heading_rad: side === -1 ? 0 : Math.PI, in_lane: null, out_lane: leg(inside, 'out') },
    ], movements: [
      surfaceMovement('off_left', outside, turnLeft), surfaceMovement('off_right', outside, turnRight),
      surfaceMovement('cross_through_sb', 'N', 'S'), surfaceMovement('cross_through_nb', 'S', 'N'),
      surfaceMovement('cross_right_to_on', turnRight, inside), surfaceMovement('cross_left_to_on', turnLeft, inside),
    ], plan: structuredClone(plan) });
    const ramp = source.toLowerCase();
    connectors.push(
      connector('off', `${ramp}-off`, { carriageway: source, element_id: 'x1' }, { terminal: id, leg: outside }),
      connector('on', `${ramp}-on`, { terminal: id, leg: inside }, { carriageway: source, element_id: 'e1' }));
  }
  return { id: 'ddi', carriageways: base.carriageways, connectors, surface: base.surface, terminals };
}

const builders = new Map([['diamond',diamondSpec],['trumpet',trumpetSpec],['parclo_a2',parcloA2Spec],
  ['cloverleaf',cloverleafSpec],['cloverleaf_cd',cloverleafCdSpec],['directional_y',directionalYSpec],['basketweave',basketweaveSpec],['stack',stackSpec],['turbine',turbineSpec],
  ['spui',spuiSpec],['ddi',ddiSpec],['double_c',doubleCSpec]]);

export function buildInterchangeSpec(type, params) {
  const build = builders.get(type);
  if (!build) throw new Error(`interchange type ${type} is not built yet`);
  return build(params);
}

export function loadInterchangeFixture(type) {
  if (!builders.has(type)) throw new Error(`interchange type ${type} is not built yet`);
  return JSON.parse(readFileSync(new URL(`./g12-interchanges/${type}.json`,import.meta.url),'utf8'));
}
