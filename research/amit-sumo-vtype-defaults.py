"""Query the vType values SUMO actually uses for the AMIT A02 single-channel network.

Usage: python research/amit-sumo-vtype-defaults.py SUMO_RUN_FOLDER
SUMO_RUN_FOLDER is an output folder of research/amit-sumo.mjs (network.net.xml + trips.rou.xml).
Values come from TraCI on the running simulation, so they are SUMO's resolved defaults, not documentation.
"""
import json
import os
import sys

sys.path.append(os.path.join(os.environ["SUMO_HOME"], "tools"))
import traci  # noqa: E402

folder = sys.argv[1]
traci.start(["sumo", "-n", os.path.join(folder, "network.net.xml"), "-r", os.path.join(folder, "trips.rou.xml"),
             "--step-length", "0.1", "--no-step-log", "--xml-validation", "never", "--end", "600"])
vt = traci.vehicletype
out = {"sumo_version": traci.getVersion()[1], "step_length_s": traci.simulation.getDeltaT(), "types": {}}
for type_id in ("car", "motorcycle"):
    out["types"][type_id] = {
        "vClass": vt.getVehicleClass(type_id), "length": vt.getLength(type_id), "width": vt.getWidth(type_id),
        "maxSpeed": vt.getMaxSpeed(type_id), "accel": vt.getAccel(type_id), "decel": vt.getDecel(type_id),
        "emergencyDecel": vt.getEmergencyDecel(type_id), "apparentDecel": vt.getApparentDecel(type_id),
        "tau": vt.getTau(type_id), "minGap": vt.getMinGap(type_id), "sigma (imperfection)": vt.getImperfection(type_id),
        "actionStepLength": vt.getActionStepLength(type_id), "speedFactor": vt.getSpeedFactor(type_id),
        "speedDev": vt.getSpeedDeviation(type_id),
    }
# Junction-model and CF extras are only queryable on a live vehicle.
seen = {}
while len(seen) < 2 and traci.simulation.getMinExpectedNumber() > 0:
    traci.simulationStep()
    for vid in traci.vehicle.getIDList():
        tid = traci.vehicle.getTypeID(vid)
        if tid in seen:
            continue
        row = {"carFollowModel": None}
        for key in ("junctionModel.jmStoplineGap", "junctionModel.jmStoplineGapMinor", "carFollowModel.startupDelay",
                    "junctionModel.jmDriveAfterRedTime", "junctionModel.jmIgnoreKeepClearTime"):
            try:
                row[key] = traci.vehicle.getParameter(vid, key)
            except traci.TraCIException as error:
                row[key] = f"error: {error}"
        try:
            row["carFollowModel"] = traci.vehicle.getParameter(vid, "carFollowModel")
        except traci.TraCIException as error:
            row["carFollowModel"] = f"error: {error}"
        seen[tid] = row
for tid, row in seen.items():
    out["types"][tid]["live_vehicle"] = row
traci.close()
print(json.dumps(out, indent=2))
