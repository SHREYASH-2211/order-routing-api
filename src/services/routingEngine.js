/**
 * Routing Engine - Core Business Logic
 *
 * Implements all eight mandatory hard routing rules plus a deterministic
 * scoring algorithm to pick the best valid driver-truck pair.
 *
 * Pure business logic (no Express/HTTP). Designed for unit testing.
 *
 * Rule constants (documented in README):
 *   Rule 1: truck available, driver on_duty, neither has another open assignment
 *   Rule 2: truck capacity_kg >= weight AND capacity_m3 >= volume
 *   Rule 3: temp_controlled order requires refrigerated truck
 *   Rule 4: hazmat order requires hazmat-approved truck AND hazmat-certified driver
 *   Rule 5: truck gvw_kg > 7500 kg requires driver licence_class === 'HMV'
 *   Rule 6: driver.depot === truck.depot
 *   Rule 7: driver.hours_driven_today + estimated_trip_hours <= 9 hours
 *   Rule 8: pickup within 100 km of depot
 */

const {
    calculateTotalDistance,
    calculateEstimatedHours,
    validatePickupWithin100km,
    getDepotCoords,
    haversineDistance
} = require('../utils/trip');

// Thresholds per the assignment
const GVW_HMV_THRESHOLD = 7500;   // kg
const MAX_DRIVING_HOURS = 9;      // driver daily driving limit
const MAX_PICKUP_DISTANCE_KM = 100;

const DEPOTS = ['DEL', 'BOM', 'BLR', 'HYD'];

// Score weights (documented precisely in README.md)
const W_DISTANCE = 1.0;          // depot-to-pickup + pickup-to-drop (minimise deadhead+trip)
const W_UNUSED_WEIGHT = 0.001;   // per kg of unused weight capacity
const W_UNUSED_VOLUME = 1.0;     // per m3 of unused volume capacity
const W_REEFER = 0.1 * 1000;     // 100 penalty per unnecessary reefer
const W_HAZMAT = 0.05 * 1000;    // 50 penalty per unnecessary hazmat resource
const W_DRIVER_RATING = 0.5;     // per (5 - rating) point — prefer higher-rated


/* =====================================================================
   Scoring
   ===================================================================== */

/**
 * Score a valid driver-truck pair. Lower score = better.
 *
 * score = W_DISTANCE * depotToPickupKm
 *       + W_UNUSED_WEIGHT * (truck.capacity_kg - order.weight_kg)
 *       + W_UNUSED_VOLUME * (truck.capacity_m3 - order.volume_m3)
 *       + W_REEFER            * (truck.refrigerated && !order.temp_controlled ? 1 : 0)
 *       + W_HAZMAT            * ((truck.hazmat_approved || driver.hazmat_certified) && !order.hazmat ? 1 : 0)
 *       + W_DRIVER_RATING     * (5 - driver.rating)
 *       + (express)           * W_DRIVER_RATING * 0.2 * (5 - driver.rating)
 *
 * Tie-breakers: driver_id ascending, then truck_id ascending.
 */
function scorePair(order, driver, truck, depotToPickupKm) {
    const unusedWeight = truck.capacity_kg - order.weight_kg;
    const unusedVolume = truck.capacity_m3 - order.volume_m3;

    const reeferPenalty = (truck.refrigerated && !order.temp_controlled) ? 1 : 0;
    const hazmatPenalty = ((truck.hazmat_approved || driver.hazmat_certified) && !order.hazmat) ? 1 : 0;

    let ratingTerm = (5 - driver.rating) * W_DRIVER_RATING;
    if (order.priority === 'express') {
        ratingTerm += (5 - driver.rating) * W_DRIVER_RATING * 0.2;
    }

    const score =
        W_DISTANCE * depotToPickupKm +
        W_UNUSED_WEIGHT * unusedWeight +
        W_UNUSED_VOLUME * unusedVolume +
        W_REEFER * reeferPenalty +
        W_HAZMAT * hazmatPenalty +
        ratingTerm;

    return Math.round(score * 1000) / 1000;
}


/* =====================================================================
   Individual rule checks
   ===================================================================== */

function checkWeightVolume(truck, order) {
    return truck.capacity_kg >= order.weight_kg &&
           truck.capacity_m3 >= order.volume_m3;
}

function checkRefrigeration(truck, order) {
    if (!order.temp_controlled) return true;
    return truck.refrigerated === true;
}

function checkHazmat(truck, driver, order) {
    if (!order.hazmat) return true;
    return truck.hazmat_approved === true && driver.hazmat_certified === true;
}

function checkGVWAndDriverLicence(truck, driver) {
    if (truck.gvw_kg > GVW_HMV_THRESHOLD) {
        return driver.licence_class === 'HMV';
    }
    return true;
}

function checkSameDepot(driver, truck) {
    return driver.depot === truck.depot;
}

function checkDrivingHours(driver, estimatedHours) {
    const precision = 10000;
    const hoursAlreadyDriven = Math.round(Number(driver.hours_driven_today) * precision);
    const tripHours = Math.round(estimatedHours * precision);
    return hoursAlreadyDriven + tripHours <= MAX_DRIVING_HOURS * precision;
}

function checkTruckAvailable(truck) {
    return truck.status === 'available';
}

function checkDriverOnDuty(driver) {
    return driver.on_duty === true;
}

/* =====================================================================
   Failure reasons
   ===================================================================== */

/**
 * Build a human-readable list of reasons why no valid pair exists.
 * Checks each hard rule independently so callers get actionable feedback.
 */
function collectFailureReasons(order, drivers, trucks) {
    const reasons = [];
    if (!drivers.some(d => d.on_duty === true)) {
        reasons.push('Rule 1: no on-duty, unassigned driver is available');
    }
    if (!trucks.some(t => t.status === 'available')) {
        reasons.push('Rule 1: no available, unassigned truck is available');
    }
    if (reasons.length) return reasons;

    let pairs = drivers.flatMap(driver => trucks.map(truck => ({ driver, truck })));
    pairs = pairs.filter(({ driver, truck }) => driver.depot === truck.depot);
    if (!pairs.length) return ['Rule 6: no available driver and truck share a depot'];

    pairs = pairs.filter(({ driver }) =>
        validatePickupWithin100km(driver.depot, order.pickup_lat, order.pickup_lon).withinLimit
    );
    if (!pairs.length) {
        const nearestKm = Math.min(...DEPOTS.map(depot =>
            validatePickupWithin100km(depot, order.pickup_lat, order.pickup_lon).distanceFromDepot
        ));
        return [`Rule 8: pickup is ${nearestKm} km from the nearest depot; maximum is 100 km`];
    }

    pairs = pairs.filter(({ truck }) => checkWeightVolume(truck, order));
    if (!pairs.length) {
        return [`Rule 2: no available truck has capacity for ${order.weight_kg} kg and ${order.volume_m3} m³`];
    }
    pairs = pairs.filter(({ truck }) => checkRefrigeration(truck, order));
    if (!pairs.length) return ['Rule 3: temperature-controlled order requires a refrigerated truck'];
    pairs = pairs.filter(({ driver, truck }) => checkHazmat(truck, driver, order));
    if (!pairs.length) {
        return ['Rule 4: hazmat orders require both an approved truck and a certified driver'];
    }
    pairs = pairs.filter(({ driver, truck }) => checkGVWAndDriverLicence(truck, driver));
    if (!pairs.length) return ['Rule 5: trucks above 7,500 kg GVW require an HMV-licenced driver'];
    pairs = pairs.filter(({ driver, truck }) => {
        const distance = calculateTotalDistance(
            driver.depot, order.pickup_lat, order.pickup_lon, order.drop_lat, order.drop_lon
        );
        return checkDrivingHours(driver, calculateEstimatedHours(distance));
    });
    if (!pairs.length) return ['Rule 7: every eligible driver would exceed the 9-hour daily limit'];
    reasons.push('No valid driver-truck combination satisfies all routing rules');
    return reasons;
}

/* =====================================================================
   Explanation
   ===================================================================== */

function buildExplanation(order, best, allPairs) {
    const d = best.driver;
    const t = best.truck;
    const parts = [];
    parts.push(
        `Selected driver ${d.driver_id} (${d.name}) and truck ${t.truck_id} (${t.type}) at depot ${best.depot}.`
    );
    parts.push(
        `Total distance ${best.totalDistanceKm} km, estimated trip ${best.estimatedHours} hours.`
    );
    if (order.hazmat) {
        parts.push('Hazmat order: required hazmat-approved truck and hazmat-certified driver.');
    }
    if (order.temp_controlled) {
        parts.push('Temperature-controlled order: refrigerated truck used.');
    }
    if (t.gvw_kg > GVW_HMV_THRESHOLD) {
        parts.push(`Truck GVW ${t.gvw_kg} kg exceeds 7500 kg, so an HMV-licenced driver was required.`);
    }
    parts.push(`Scoring: ${best.score} (lower is better). ${allPairs.length} valid pair(s) found; the best was chosen.`);
    if (order.priority === 'express') {
        parts.push('Express order: higher-rated drivers preferred in scoring.');
    }
    return parts.join(' ');
}

/* =====================================================================
   Main entry point
   ===================================================================== */

/**
 * Find the best valid driver-truck pair for an order.
 *
 * @param {object} order        validated order (must already pass Zod validation)
 * @param {Array} drivers       driver rows from DB; must already exclude drivers with
 *                              open assignments (caller applies that filter)
 * @param {Array} trucks        truck rows from DB; must already exclude trucks with
 *                              open assignments (caller applies that filter)
 * @returns {{
   success: true,
   pair: { driver, truck, depot, total_distance_km, estimated_hours, score, explanation }
 } | {
   success: false,
   reasons: string[]
 }}
 */
function routeOrder(order, drivers, trucks) {
    const validPairs = [];

    // Group by depot
    const driversByDepot = {};
    const trucksByDepot = {};
    for (const d of drivers) {
        (driversByDepot[d.depot] = driversByDepot[d.depot] || []).push(d);
    }
    for (const t of trucks) {
        (trucksByDepot[t.depot] = trucksByDepot[t.depot] || []).push(t);
    }

    for (const depot of DEPOTS) {
        const depotDrivers = driversByDepot[depot] || [];
        const depotTrucks = trucksByDepot[depot] || [];
        if (depotDrivers.length === 0 || depotTrucks.length === 0) continue;

        // Rule 8: pickup must be within 100 km of this depot
        const pickupCheck = validatePickupWithin100km(
            depot, order.pickup_lat, order.pickup_lon);
        if (!pickupCheck.withinLimit) continue;

        for (const driver of depotDrivers) {
            // Rule 1: driver must be on duty
            if (!checkDriverOnDuty(driver)) continue;

            for (const truck of depotTrucks) {
                // Rule 1: truck must be available
                if (!checkTruckAvailable(truck)) continue;

                // Rule 6: same depot (already grouped, guaranteed true)

                // Rule 2: weight & volume
                if (!checkWeightVolume(truck, order)) continue;

                // Rule 3: refrigeration
                if (!checkRefrigeration(truck, order)) continue;

                // Rule 4: hazmat
                if (!checkHazmat(truck, driver, order)) continue;

                // Rule 5: GVW > 7500 requires HMV driver
                if (!checkGVWAndDriverLicence(truck, driver)) continue;

                // Compute trip distances & hours
                const totalDistanceKm = calculateTotalDistance(
                    depot,
                    order.pickup_lat, order.pickup_lon,
                    order.drop_lat, order.drop_lon);
                const estimatedHours = calculateEstimatedHours(totalDistanceKm);

                // Rule 7: driving hours
                if (!checkDrivingHours(driver, estimatedHours)) continue;

                const depotToPickupKm = haversineDistance(
                    getDepotCoords(depot).lat, getDepotCoords(depot).lon,
                    order.pickup_lat, order.pickup_lon);

                const pair = {
                    driver,
                    truck,
                    depot,
                    totalDistanceKm,
                    estimatedHours,
                    depotToPickupKm
                };
                pair.score = scorePair(order, driver, truck, depotToPickupKm);
                validPairs.push(pair);
            }
        }
    }

    if (validPairs.length === 0) {
        const reasons = collectFailureReasons(order, drivers, trucks);
        return { success: false, reasons };
    }

    // Deterministic ordering: score asc, then driver_id asc, then truck_id asc
    validPairs.sort((a, b) => {
        if (a.score !== b.score) return a.score - b.score;
        if (a.driver.driver_id < b.driver.driver_id) return -1;
        if (a.driver.driver_id > b.driver.driver_id) return 1;
        if (a.truck.truck_id < b.truck.truck_id) return -1;
        if (a.truck.truck_id > b.truck.truck_id) return 1;
        return 0;
    });

    const best = validPairs[0];
    return {
        success: true,
        pair: {
            driver: best.driver,
            truck: best.truck,
            depot: best.depot,
            total_distance_km: best.totalDistanceKm,
            estimated_hours: best.estimatedHours,
            score: best.score,
            explanation: buildExplanation(order, best, validPairs)
        }
    };
}

module.exports = {
    routeOrder,
    scorePair,
    checkWeightVolume,
    checkRefrigeration,
    checkHazmat,
    checkGVWAndDriverLicence,
    checkSameDepot,
    checkDrivingHours,
    checkTruckAvailable,
    checkDriverOnDuty,
    collectFailureReasons,
    buildExplanation,
    GVW_HMV_THRESHOLD,
    MAX_DRIVING_HOURS,
    MAX_PICKUP_DISTANCE_KM
};
