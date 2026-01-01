import assert from "node:assert/strict";
import test from "node:test";
import { parseFreewayVdInventory, parseFreewayVdLive } from "./freeway-vd.mjs";

const trafficNamespace = "http://traffic.transportdata.tw/standard/traffic/schema/";

test("normalizes one static inventory row per detection link", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <traffic:VDList xmlns:traffic="${trafficNamespace}" xmlns:vendor="urn:vendor">
      <traffic:VDs>
        <traffic:VD>
          <traffic:VDID>VD-N2-E-8.680-M-LOOP</traffic:VDID>
          <traffic:DetectionLinks>
            <link:DetectionLink xmlns:link="${trafficNamespace}">
              <vendor:LinkID>ignored</vendor:LinkID>
              <link:LinkID>000020008680E</link:LinkID>
              <link:RoadDirection>E</link:RoadDirection>
              <link:LaneNum>3</link:LaneNum><link:ActualLaneNum>4</link:ActualLaneNum>
            </link:DetectionLink>
            <traffic:DetectionLink>
              <traffic:LinkID>000020008680W</traffic:LinkID>
              <traffic:RoadDirection>W</traffic:RoadDirection><traffic:LaneNum>2</traffic:LaneNum>
            </traffic:DetectionLink>
          </traffic:DetectionLinks>
          <traffic:RoadID>000020</traffic:RoadID><traffic:LocationType>5</traffic:LocationType>
          <traffic:PositionLon>121.24815</traffic:PositionLon><traffic:PositionLat>25.01435</traffic:PositionLat>
          <traffic:LocationMile>8K+680</traffic:LocationMile>
        </traffic:VD>
      </traffic:VDs>
    </traffic:VDList>`;

  const detector = {
    id: "VD-N2-E-8.680-M-LOOP", road_id: "000020", location_type: 5,
    location_mile: "8K+680", position_lon: 121.24815, position_lat: 25.01435,
  };
  assert.deepEqual(parseFreewayVdInventory(xml), [
    { ...detector, link_id: "000020008680E", road_direction: "E", lane_count: 3 },
    { ...detector, link_id: "000020008680W", road_direction: "W", lane_count: 2 },
  ]);
});

test("reads live lanes by link and keeps valid zero readings and source timestamps", () => {
  const xml = `<VDLiveList xmlns="${trafficNamespace}">
    <UpdateTime>2026-11-21T09:01:34+08:00</UpdateTime>
    <UpdateInterval>60</UpdateInterval>
    <VDLives>
      <VDLive>
        <VDID>VD-N2-E-8.680-M-LOOP</VDID>
        <LinkFlows>
          <LinkFlow><LinkID>000020008680E</LinkID><Lanes>
            <Lane>
              <LaneID>0</LaneID><LaneType>1</LaneType><Speed>92</Speed><Occupancy>13.5</Occupancy>
              <Vehicles>
                <Vehicle><VehicleType>S</VehicleType><Volume>15</Volume><Speed>92</Speed></Vehicle>
                <Vehicle><VehicleType>L</VehicleType><Volume>0</Volume><Speed>0</Speed></Vehicle>
              </Vehicles>
            </Lane>
          </Lanes></LinkFlow>
          <LinkFlow><LinkID>000020008680W</LinkID><Lanes>
            <Lane><LaneID>0</LaneID><LaneType>1</LaneType><Speed>0</Speed><Occupancy>0</Occupancy><Vehicles/></Lane>
          </Lanes></LinkFlow>
        </LinkFlows>
        <Status>0</Status><DataCollectTime>2026-11-21T09:01:00+08:00</DataCollectTime>
      </VDLive>
    </VDLives>
  </VDLiveList>`;

  assert.deepEqual(parseFreewayVdLive(xml), {
    updated_at: "2026-11-21T09:01:34+08:00", interval_s: 60,
    detectors: [{
      id: "VD-N2-E-8.680-M-LOOP", status: 0, collected_at: "2026-11-21T09:01:00+08:00",
      lanes: [
        {
          id: 0, link_id: "000020008680E", type: 1, speed_kph: 92, occupancy_pct: 13.5,
          vehicle_classes: [{ type: "S", count: 15, speed_kph: 92 }, { type: "L", count: 0, speed_kph: 0 }],
        },
        { id: 0, link_id: "000020008680W", type: 1, speed_kph: 0, occupancy_pct: 0, vehicle_classes: [] },
      ],
    }],
  });
});

test("represents abnormal and absent live measurements as null", () => {
  const xml = `<VDLiveList><UpdateInterval>1 minute</UpdateInterval><VDLives>
    <VDLive>
      <VDID>offline</VDID><Status>3</Status>
      <LinkFlows><LinkFlow><LinkID>001</LinkID><Lanes>
        <Lane><LaneID>0</LaneID><Speed>-99</Speed><Occupancy/></Lane>
        <Lane><LaneID>1</LaneID><Occupancy>101</Occupancy><Vehicles>
          <Vehicle><VehicleType>S</VehicleType><Volume>-99</Volume><Speed>0xFF</Speed></Vehicle>
        </Vehicles></Lane>
      </Lanes></LinkFlow></LinkFlows>
    </VDLive>
  </VDLives></VDLiveList>`;

  assert.deepEqual(parseFreewayVdLive(xml), {
    updated_at: null, interval_s: null,
    detectors: [{
      id: "offline", status: 3, collected_at: null,
      lanes: [
        { id: 0, link_id: "001", type: null, speed_kph: null, occupancy_pct: null, vehicle_classes: null },
        {
          id: 1, link_id: "001", type: null, speed_kph: null, occupancy_pct: null,
          vehicle_classes: [{ type: "S", count: null, speed_kph: null }],
        },
      ],
    }],
  });
});

test("rejects a non-VD root and malformed XML", () => {
  assert.throws(() => parseFreewayVdLive("<html/>"), /VDLiveList/);
  assert.throws(() => parseFreewayVdInventory("<VDList><VDs></VDList>"), /mismatched closing tag/);
});

test("reads legacy Freeway Bureau archive spellings without altering the raw records", () => {
  const inventory = `<VDList xmlns="${trafficNamespace}"><VDs><VD><VDID>legacy</VDID>
    <DectionLinks><DectionLink><LinkID>south</LinkID><RoadDirection>S</RoadDirection><LaneNum>3</LaneNum>
    </DectionLink></DectionLinks></VD></VDs></VDList>`;
  const live = `<VDLiveList xmlns="${trafficNamespace}"><VDLives>
    <VDLive><VDID>healthy</VDID><status>0</status></VDLive>
    <VDLive><VDID>offline</VDID><status>3</status></VDLive>
    <VDLive><VDID>modern</VDID><Status>2</Status><status>0</status></VDLive>
  </VDLives></VDLiveList>`;
  assert.deepEqual(parseFreewayVdInventory(inventory).map(({ link_id, lane_count }) => [link_id, lane_count]), [["south", 3]]);
  assert.deepEqual(parseFreewayVdLive(live).detectors.map(({ status }) => status), [0, 3, 2]);
});
