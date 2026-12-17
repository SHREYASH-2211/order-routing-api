/**
 * Trip estimation utilities
 * Calculates total distance and estimated trip hours for an order.
 *
 * Total distance = depot-to-pickup distance + pickup-to-drop distance
 * Estimated trip hours = total_distance / 40 + 0.5 (handling time)
 *
 * Uses haversineDistance from ./haversine
 */
const { haversineDistance } = require('./haversine');

/**
 * Depot coordinates (exact, as specified in the assignment)
 */
const DEPOT_COORDS = {
    DEL: { lat: 28.6139, lon: 77.2090 },
    BOM: { lat: 19.0760, lon: 72.8777 },
    BLR: { lat: 12.9716, lon: 77.5946 },
    HYD: { lat: 17.3850, lon: 78.4867 }
};

/**
 * Get depot coordinates by depot code
 */
function getDepotCoords(depotCode) {
    return DEPOT_COORDS[depotCode];
}

/**
 * Calculate total distance for routing an order.
 * Total distance = depot-to-pickup + pickup-to-drop
 *
 * @param {string} depot - Depot code (DEL, BOM, BLR, HYD)
 * @param {number} pickupLat - Pickup latitude
 * @param {number} pickupLon - Pickup longitude
 * @param {number} dropLat - Drop latitude
 * @param {number} dropLon - Drop longitude
 * @returns {number} Total distance in km (rounded to 4 decimal places)
 */
function calculateTotalDistance(depot, pickupLat, pickupLon, dropLat, dropLon) {
    const depotCoords = getDepotCoords(depot);
    if (!depotCoords) throw new Error(`Unknown depot: ${depot}`);

    const d1 = haversineDistance(depotCoords.lat, depotCoords.lon, pickupLat, pickupLon);
    const d2 = haversineDistance(pickupLat, pickupLon, dropLat, dropLon);
    const total = d1 + d2;
    return Math.round(total * 10000) / 10000;
}

/**
 * Calculate estimated trip hours.
 * (total distance / 40 km/h) + 0.5 hours handling
 *
 * @param {number} totalDistanceKm - Total distance in km
 * @returns {number} Estimated hours (rounded to 4 decimal places)
 */
function calculateEstimatedHours(totalDistanceKm) {
    const hours = (totalDistanceKm / 40) + 0.5;
    return Math.round(hours * 10000) / 10000;
}

/**
 * Validate that the pickup location is within 100 km of the depot.
 *
 * @param {string} depot - Depot code
 * @param {number} pickupLat - Pickup latitude
 * @param {number} pickupLon - Pickup longitude
 * @returns {{ withinLimit: boolean, distanceFromDepot: number }} Result object
 */
function validatePickupWithin100km(depot, pickupLat, pickupLon) {
    const depotCoords = getDepotCoords(depot);
    if (!depotCoords) {
        return { withinLimit: false, distanceFromDepot: -1, error: 'Unknown depot' };
    }

    const distance = haversineDistance(depotCoords.lat, depotCoords.lon, pickupLat, pickupLon);
    const withinLimit = distance <= 100 + 1e-9;
    return { withinLimit, distanceFromDepot: Math.round(distance * 10000) / 10000 };
}

module.exports = {
    haversineDistance,
    getDepotCoords,
    calculateTotalDistance,
    calculateEstimatedHours,
    validatePickupWithin100km,
    DEPOT_COORDS
};
