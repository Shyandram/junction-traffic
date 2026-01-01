// Acknowledgments the tick-read lint needs to follow the tick through the engine (corridor-tick-sites.mjs rules T2 and T4). Each entry was checked by
// reading the code at the named site; the lint fails when a listed site no longer exists (stale) and when a new one appears that is not listed.

/** Member calls carrying a tick value: site "file::scope::.callee" (or a bare callee the source cannot resolve) -> its real targets. A target is
 * "file::scope.path" (parameters by position), "file::scope.path(name)" (that name becomes a tick local of the scope: closures and callbacks), or
 * "none: reason" (nothing further to follow). */
export const TICK_EDGES = Object.freeze({
  "research/amit-signal-motion.mjs::createAmitSignalMotionAudit.recordHistory::startInclude": ["none: field-audit code (createAmitSignalMotionAudit is never called by the engine; corridor-queue-start imports only START_RULE_CONSTANTS and START_RULE_FUNCTIONS)"],
  "research/amit-signal-motion.mjs::createAmitSignalMotionAudit.admitStarts::startInclude": ["none: field-audit code (createAmitSignalMotionAudit is never called by the engine)"],
  "research/amit-signal-motion.mjs::createAmitSignalMotionAudit.advanceStarts::.trigger": ["research/amit-signal-motion.mjs::confirmedOnsetStep"],
  "research/corridor-controls.mjs::compileCorridorControls.at::.at": ["research/corridor-signal-fail-safe.mjs::compileSignalFailSafes.at"],
  "research/corridor-emergency-pullovers.mjs::classifyFailureStop::nativeFailureStop": ["none: the native twin (nativeCore.classifyVehicleFailureStop) of the JS branch below it; its tick input is stoppedSeconds, inventoried here"],
  "research/corridor-lane-change.mjs::compileLaneChanges.plan::.driverConditionsAt": ["research/corridor-weather.mjs::compileWeather.driverConditionsAt"],
  "research/corridor-queue-start.mjs::compileLognormalPosition.observe::stepTrigger": ["research/amit-signal-motion.mjs::confirmedOnsetStep"],
  "research/corridor-queue-start.mjs::compileLognormalPosition.observe::.get": ["none: Map#get (stops by id)"],
  "research/corridor-rail-crossing.mjs::trainTimeline::.has": ["none: Map#has"],
  "research/corridor-rail-crossing.mjs::trainTimeline::.get": ["none: Map#get"],
  "research/corridor-single-lane.mjs::compileSingleLaneSections.plan::nativePlan": ["none: the native twin (nativeCore.planSingleLaneSections) of the JS plan; the tick it receives is the plan's own tick parameter, inventoried in plan"],
  "research/corridor-weather.mjs::compileWeather.updateAt::dryingAt": ["research/corridor-weather.mjs::compileSurfaceDrying(now)"],
  "research/corridor-world.mjs::closedGate::.turnRestricted": ["research/corridor-world.mjs::prepareScenario(tick)"],
  "research/corridor-world.mjs::motionGripAt::.gripAt": ["research/corridor-weather.mjs::compileWeather.gripAt"],
  "research/corridor-world.mjs::reserveCrossings::.pass": ["research/corridor-taiwan-junction.mjs::compileTaiwanJunctions.pass"],
  "research/corridor-world.mjs::drivingEnvironment::.driverConditionsAt": ["research/corridor-weather.mjs::compileWeather.driverConditionsAt"],
  "research/corridor-world.mjs::trackOnset::.markInfeasible": ["research/corridor-overrun.mjs::overrunEpisodes.markInfeasible"],
  "research/corridor-world.mjs::prepareExactFlowRequest::.prepareRequest": ["research/corridor-world.mjs::prepareScenario.prepareRequest"],
  "research/corridor-world.mjs::trafficAt::.at": ["research/corridor-controls.mjs::compileCorridorControls.at"],
  "research/corridor-world.mjs::CorridorWorld.restoreFlow.prepare::.prepareRequest": ["research/corridor-world.mjs::prepareScenario.prepareRequest"],
  "research/corridor-world.mjs::CorridorWorld.restoreExactFlow::.at": ["research/corridor-controls.mjs::compileCorridorControls.at"],
  "research/corridor-world.mjs::CorridorWorld.restoreExactFlow::.#initialize": ["research/corridor-world.mjs::CorridorWorld.#initialize"],
  "research/corridor-world.mjs::CorridorWorld.restoreExactFlow::.#restoreContacts": ["research/corridor-world.mjs::CorridorWorld.#restoreContacts"],
  "research/corridor-world.mjs::CorridorWorld.#observe::.observe": ["research/corridor-parking.mjs::CorridorParking.observe"],
  "research/corridor-world.mjs::CorridorWorld.#observe::.at": ["research/corridor-weather.mjs::compileWeather.at"],
  "research/corridor-world.mjs::CorridorWorld.stepWithTrafficPolicy::.boundary": ["research/corridor-boundary.mjs::compileBoundaryExchange.parse"],
  "research/corridor-world.mjs::CorridorWorld.#advance::boundary": ["research/corridor-boundary.mjs::compileBoundaryExchange.parse"],
  "research/corridor-world.mjs::CorridorWorld.#advance::.at": ["research/corridor-controls.mjs::compileCorridorControls.at"],
  "research/corridor-world.mjs::CorridorWorld.#advance::.forecastQueueClearances": ["research/corridor-controls.mjs::compileCorridorControls.forecastQueueClearances"],
  "research/corridor-world.mjs::CorridorWorld.#advance.visible::.opticalTransmission": ["research/corridor-weather.mjs::compileWeather.opticalTransmission"],
  "research/corridor-world.mjs::CorridorWorld.#advance::.emitChanges": ["research/corridor-rail-crossing.mjs::compileRailCrossings.emitChanges"],
  "research/corridor-world.mjs::CorridorWorld.#advance::.plan": ["research/corridor-single-lane.mjs::compileSingleLaneSections.plan"],
  "research/corridor-world.mjs::CorridorWorld.#advance::.advance": ["research/corridor-driver-response.mjs::compileDriverResponse.advance"],
  "research/corridor-world.mjs::CorridorWorld.#advance::.startEntry": ["research/corridor-parking.mjs::CorridorParking.startEntry"],
  "research/driver-visibility.mjs::sampleTarget::.opticalTransmission": ["research/corridor-weather.mjs::compileWeather.opticalTransmission"],
  "research/range-sensors.mjs::transmissionAt::.opticalTransmission": ["research/corridor-weather.mjs::compileWeather.opticalTransmission"],
  "research/range-sensors.mjs::appendRainClutter::.conditionsAt": ["research/corridor-weather.mjs::compileWeather.conditionsAt"],
  "research/range-sensors.mjs::radarReturns::.rainExposure": ["research/corridor-weather.mjs::compileWeather.rainExposure"],
  "research/range-sensors.mjs::compileRangeSensors.sample::.has": ["none: Map#has (pending deliveries by tick)"],
  "research/range-sensors.mjs::compileRangeSensors.sample::.get": ["none: Map#get (pending deliveries by tick)"],
});

/** Tick-derived locals the lint does not follow further, because the site that derives them is inventoried and its entry's predicate covers every
 * use: "file::scope::name". */
export const TICK_CUTS = Object.freeze({
  "research/corridor-world.mjs::CorridorWorld.#admitToRoad::demand": "derived from `this.#tick > request.tick` (adaptive entry after the request tick); #admitToRoad runs only for a request being admitted, so the scheduled-demand predicate of that site covers every use",
  "research/corridor-world.mjs::CorridorWorld.#admitToRoad::speed": "derived from `this.#tick === request.tick` (entry speed at the request tick); covered as for demand",
});

/** Current-tick carriers under a name without "tick": every read of the name is a site (rule T1). */
export const TICK_CARRIERS = Object.freeze({
  time_ns: "observation time (tick * step_ns): the observation and the driver-visibility sample input",
});

/** Tick values stored under a property name without "tick" (rule T2 stores): "file::scope::property" -> { kind, reason }. kind "carrier" makes the name a
 * carrier (TICK_CARRIERS); "state" = persisted in the world's state (a later change rewrites state, so the held_rest probe's bit-identity check sees it;
 * any comparison with the current tick reads a tick site); "schedule" = a scenario schedule bound (compile time; compared against the current tick at a
 * tick site); "duration" = a length in ticks, not an absolute tick; "output" = an event, observation or frame field (not read back by the step). */
export const TICK_STORES = Object.freeze({
  "research/amit-signal-motion.mjs::confirmedOnsetStep::onset": { kind: "state", reason: "the confirmed-onset trigger's onset tick, kept in the queue-start window state (motion.queueStartStates)" },
  "research/amit-signal-motion.mjs::confirmedOnsetStep::detection": { kind: "state", reason: "the trigger's detection tick, kept in the queue-start window state" },
  "research/amit-signal-motion.mjs::createAmitSignalMotionAudit.startRows::onset_s": { kind: "output", reason: "field-audit code, not called by the engine" },
  "research/amit-signal-motion.mjs::createAmitSignalMotionAudit.startRows::detection_s": { kind: "output", reason: "field-audit code, not called by the engine" },
  "research/amit-signal-motion.mjs::createAmitSignalMotionAudit.startRows::leader_trigger_s": { kind: "output", reason: "field-audit code, not called by the engine" },
  "research/amit-signal-motion.mjs::createAmitSignalMotionAudit.observe::onset": { kind: "output", reason: "field-audit code, not called by the engine" },
  "research/amit-signal-motion.mjs::createAmitSignalMotionAudit.result::sustained_motion_offset_s": { kind: "output", reason: "field-audit code, not called by the engine" },
  "research/amit-signal-motion.mjs::createAmitSignalMotionAudit.result::motion_to_passage_s": { kind: "output", reason: "field-audit code, not called by the engine" },
  "research/corridor-driver-response.mjs::compileAttentionGaps::start": { kind: "schedule", reason: "attention-gap window start (scenario driver_response)" },
  "research/corridor-driver-response.mjs::compileAttentionGaps::end": { kind: "schedule", reason: "attention-gap window end (scenario driver_response)" },
  "research/corridor-driver-response.mjs::compileDriverResponse::delay": { kind: "duration", reason: "reaction_ticks (a length in ticks from the scenario)" },
  "research/corridor-driver-response.mjs::compileDriverResponse::hold": { kind: "duration", reason: "hold_ticks (a length in ticks from the scenario)" },
  "research/corridor-driver-response.mjs::compileDriverResponse.advance::noticed": { kind: "state", reason: "driver-response state (the tick a target was noticed)" },
  "research/corridor-driver-response.mjs::compileDriverResponse.advance::started": { kind: "state", reason: "driver-response state (the tick a response started)" },
  "research/corridor-merge-guard.mjs::compileMergeGuard.planEntries::requested": { kind: "state", reason: "a body's (original) request tick, constant per body: the FIFO order key of an entry claim" },
  "research/corridor-merge-guard.mjs::compileMergeGuard.planZipper::requested": { kind: "state", reason: "a body's (original) request tick, constant per body: the FIFO order key of a zipper claim" },
  "research/corridor-parking.mjs::CorridorParking.constructor::ready": { kind: "state", reason: "parking release tick (facility state)" },
  "research/corridor-parking.mjs::CorridorParking.startEntry::ready": { kind: "state", reason: "parking entry-service end tick (facility state)" },
  "research/corridor-parking.mjs::CorridorParking.advance::ready": { kind: "state", reason: "parking exit-service end tick (facility state)" },
  "research/corridor-red-behavior.mjs::compileRedEntryBehavior.decide::start": { kind: "schedule", reason: "red window start (signal plan) in a red-entry permission" },
  "research/corridor-red-behavior.mjs::compileRedEntryBehavior.decide::end": { kind: "schedule", reason: "red window end (signal plan) in a red-entry permission" },
  "research/corridor-transit.mjs::transitObservation::phase": { kind: "output", reason: "transit observation field (dwelling / ready)" },
  "research/corridor-world.mjs::prepareScenario.prepareRequest::start": { kind: "schedule", reason: "a request's red-entry window start (scenario)" },
  "research/corridor-world.mjs::prepareScenario.prepareRequest::end": { kind: "schedule", reason: "a request's red-entry window end (scenario)" },
  "research/corridor-world.mjs::rerouteAroundQueue::lastCongestionReroute": { kind: "state", reason: "the tick of a body's last congestion reroute (body state)" },
  "research/corridor-world.mjs::recordCannotStop::collision_key": { kind: "output", reason: "event key string" },
  "research/corridor-world.mjs::CorridorWorld.#recordExposure::collision_key": { kind: "output", reason: "event key string" },
  "research/corridor-world.mjs::CorridorWorld.#advance::end_reason": { kind: "output", reason: "frame field (duration reached)" },
  "research/driver-visibility.mjs::compileObserver::period": { kind: "duration", reason: "period_ticks" },
  "research/green-discharge-comparison.mjs::continuousGreenWindows::end": { kind: "schedule", reason: "green window end (signal plan analysis)" },
  "research/range-sensors.mjs::compileSensor::period": { kind: "duration", reason: "period_ticks" },
  "research/signal-timeline.mjs::redSignalWindows::knownOnset": { kind: "schedule", reason: "red window annotation (signal plan, compile time)" },
  "research/corridor-physics-feed.mjs::sustainedEvents::end_time_ns": { kind: "output", reason: "external physics event field" },
  "research/amit-signal-motion.mjs::createAmitSignalMotionAudit.result::passage_offset_s": { kind: "output", reason: "field-audit code, not called by the engine" },
  "research/green-discharge-comparison.mjs::groupGreenCrossings::time": { kind: "output", reason: "green-discharge comparison rows (analysis helper)" },
  "research/range-sensors.mjs::compileRangeSensors.sample.withAvailability::available_time_ns": { kind: "output", reason: "sensor row availability time (observation output)" },
});
