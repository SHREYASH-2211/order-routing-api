const routingEngine = require('../../src/services/routingEngine');
const { validateOrder } = require('../../src/validators/orderValidator');
const { calculateEstimatedHours, calculateTotalDistance } = require('../../src/utils/trip');
const { haversineDistance } = require('../../src/utils/haversine');

const order = {
    order_id: 'TEST-1',
    customer: 'Test',
    pickup_lat: 28.6139,
    pickup_lon: 77.209,
    drop_lat: 28.7,
    drop_lon: 77.3,
    weight_kg: 100,
    volume_m3: 1,
    temp_controlled: false,
    hazmat: false,
    priority: 'standard'
};
const driver = overrides => ({
    driver_id: 'D1',
    name: 'Driver',
    licence_class: 'LMV',
    hazmat_certified: false,
    depot: 'DEL',
    hours_driven_today: 0,
    on_duty: true,
    rating: 4,
    ...overrides
});
const truck = overrides => ({
    truck_id: 'T1',
    type: 'mini',
    capacity_kg: 750,
    capacity_m3: 4,
    gvw_kg: 1800,
    refrigerated: false,
    hazmat_approved: false,
    depot: 'DEL',
    status: 'available',
    ...overrides
});
const route = (o = order, d = driver(), t = truck()) =>
    routingEngine.routeOrder(o, [d], [t]);

describe('routing hard rules', () => {
    test('routes a valid driver and truck, returning reason and trip estimate', () => {
        const result = route();
        expect(result.success).toBe(true);
        expect(result.pair).toMatchObject({ driver: { driver_id: 'D1' }, truck: { truck_id: 'T1' } });
        expect(result.pair.explanation).toContain('Scoring:');
        expect(result.pair.estimated_hours).toBeCloseTo(
            calculateEstimatedHours(result.pair.total_distance_km)
        );
    });

    test('prefers a higher-rated driver and applies deterministic ID tie-breakers', () => {
        const lowerRated = driver({ driver_id: 'D1', rating: 3 });
        const higherRated = driver({ driver_id: 'D2', rating: 5 });
        expect(routingEngine.routeOrder(order, [lowerRated, higherRated], [truck()])
            .pair.driver.driver_id).toBe('D2');
        expect(routingEngine.routeOrder(order, [driver({ driver_id: 'D2' }), driver({ driver_id: 'D1' })],
            [truck()]).pair.driver.driver_id).toBe('D1');
    });

    test('rejects off-duty drivers and unavailable trucks', () => {
        expect(route(order, driver({ on_duty: false })).success).toBe(false);
        expect(route(order, driver(), truck({ status: 'maintenance' })).success).toBe(false);
    });

    test('enforces weight and volume capacity', () => {
        expect(route({ ...order, weight_kg: 751 }).success).toBe(false);
        expect(route({ ...order, volume_m3: 4.01 }).success).toBe(false);
    });

    test('requires a refrigerated truck for temperature-controlled orders', () => {
        expect(route({ ...order, temp_controlled: true }).success).toBe(false);
        expect(route({ ...order, temp_controlled: true }, driver(),
            truck({ refrigerated: true })).success).toBe(true);
    });

    test('requires both hazmat approvals', () => {
        const hazmatOrder = { ...order, hazmat: true };
        expect(route(hazmatOrder, driver({ hazmat_certified: true }), truck()).success).toBe(false);
        expect(route(hazmatOrder, driver(), truck({ hazmat_approved: true })).success).toBe(false);
        expect(route(hazmatOrder, driver({ hazmat_certified: true }),
            truck({ hazmat_approved: true })).success).toBe(true);
    });

    test('requires an HMV licence above the 7500 kg gross vehicle threshold', () => {
        const heavyTruck = truck({ gvw_kg: 7500.01 });
        expect(route(order, driver(), heavyTruck).success).toBe(false);
        expect(route(order, driver({ licence_class: 'HMV' }), heavyTruck).success).toBe(true);
    });

    test('requires matching depots', () => {
        expect(routingEngine.checkSameDepot(driver(), truck({ depot: 'BOM' }))).toBe(false);
        expect(route(order, driver(), truck({ depot: 'BOM' })).success).toBe(false);
    });

    test('does not exceed the daily driving-hours limit, including decimal DB values', () => {
        const tripHours = calculateEstimatedHours(calculateTotalDistance(
            'DEL', order.pickup_lat, order.pickup_lon, order.drop_lat, order.drop_lon
        ));
        expect(route(order, driver({ hours_driven_today: String(9 - tripHours - 0.01) })).success).toBe(true);
        expect(route(order, driver({ hours_driven_today: String(9 - tripHours + 0.001) })).success).toBe(false);
    });

    test('accepts exactly nine hours and rejects any additional driving time', () => {
        const zeroDistanceOrder = {
            ...order,
            pickup_lat: 28.6139,
            pickup_lon: 77.209,
            drop_lat: 28.6139,
            drop_lon: 77.209
        };
        expect(route(zeroDistanceOrder, driver({ hours_driven_today: 8.5 })).success).toBe(true);
        expect(route(zeroDistanceOrder, driver({ hours_driven_today: 8.5001 })).success).toBe(false);
    });

    test('requires pickup within 100 km of the same depot', () => {
        const tooFar = { ...order, pickup_lat: 29.7 };
        expect(route(tooFar).success).toBe(false);
    });

    test('accepts pickup at 100 km and rejects a point just beyond the boundary', () => {
        const boundaryOffset = (100 / 6371) * (180 / Math.PI);
        const atBoundary = { ...order, pickup_lat: 28.6139 + boundaryOffset };
        const beyondBoundary = { ...order, pickup_lat: 28.6139 + boundaryOffset + 0.000001 };
        expect(route(atBoundary).success).toBe(true);
        expect(route(beyondBoundary).success).toBe(false);
    });
});

describe('distance and order validation', () => {
    test('haversine distance is zero for identical points and symmetric', () => {
        expect(haversineDistance(10, 20, 10, 20)).toBe(0);
        expect(haversineDistance(10, 20, -5, 30))
            .toBe(haversineDistance(-5, 30, 10, 20));
    });

    test('rejects non-positive cargo and malformed coordinates/priorities', () => {
        expect(validateOrder(order).success).toBe(true);
        expect(validateOrder({ ...order, weight_kg: 0 }).success).toBe(false);
        expect(validateOrder({ ...order, pickup_lat: 91 }).success).toBe(false);
        expect(validateOrder({ ...order, priority: 'urgent' }).success).toBe(false);
        expect(validateOrder(null).success).toBe(false);
    });

    test('rejects oversized and whitespace-only strings and trims valid strings', () => {
        expect(validateOrder({ ...order, order_id: ' '.repeat(21) }).success).toBe(false);
        expect(validateOrder({ ...order, order_id: 'X'.repeat(21) }).success).toBe(false);
        expect(validateOrder({ ...order, customer: ' '.repeat(101) }).success).toBe(false);
        expect(validateOrder({ ...order, customer: 'C'.repeat(101) }).success).toBe(false);
        expect(validateOrder({ ...order, order_id: '😀'.repeat(20) }).success).toBe(true);
        expect(validateOrder({ ...order, order_id: '😀'.repeat(21) }).success).toBe(false);
        expect(validateOrder({ ...order, order_id: '  ID-1  ', customer: ' Customer ' }).value)
            .toMatchObject({ order_id: 'ID-1', customer: 'Customer' });
    });
});

describe('CSV parsing and validation', () => {
    const { parseCsvContent, validateDriver, validateTruck } = require('../../scripts/seed');

    test('parses quoted commas and escaped quotes, and rejects malformed CSV headers/quotes', () => {
        expect(parseCsvContent('id,name\r\n1,"Smith, ""Sam"""').at(0).values.name)
            .toBe('Smith, "Sam"');
        expect(() => parseCsvContent('id,id\n1,2')).toThrow('duplicate column names');
        expect(() => parseCsvContent('id,name\n1,"broken')).toThrow('Unclosed quoted field');
        expect(() => parseCsvContent('id,name\n1,"closed"x')).toThrow('after closing quote');
    });

    test('rejects invalid CSV numeric values and unsupported truck types', () => {
        expect(validateDriver({
            driver_id: 'D1', name: 'Driver', licence_class: 'LMV',
            hazmat_certified: 'false', depot: 'DEL', hours_driven_today: 'NaN',
            on_duty: 'true', rating: '4.0'
        })).toContain('Invalid hours_driven_today: NaN');
        expect(validateTruck({
            truck_id: 'T1', type: 'spaceship', capacity_kg: '100',
            capacity_m3: '1', gvw_kg: '1000', refrigerated: 'false',
            hazmat_approved: 'false', depot: 'DEL', status: 'available'
        })).toContain('Invalid type: spaceship');
        expect(validateTruck({
            truck_id: 'T2', type: 'mini', capacity_kg: '0x10',
            capacity_m3: '1', gvw_kg: '1000', refrigerated: 'false',
            hazmat_approved: 'false', depot: 'DEL', status: 'available'
        })).toContain('Invalid capacity_kg: 0x10');
    });
});
