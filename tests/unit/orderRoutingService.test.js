jest.mock('../../src/services/routingEngine', () => ({
    routeOrder: jest.fn(),
    checkDrivingHours: jest.fn()
}));
jest.mock('../../src/repositories/assignmentRepository', () => ({
    findOrderById: jest.fn(),
    findAssignmentByOrderId: jest.fn(),
    insertOrder: jest.fn(),
    insertAssignment: jest.fn()
}));
jest.mock('../../src/repositories/resourceRepository', () => ({
    getAvailableDrivers: jest.fn(),
    getAvailableTrucks: jest.fn()
}));
jest.mock('../../src/repositories/db', () => ({
    getClient: jest.fn()
}));

const routingEngine = require('../../src/services/routingEngine');
const assignmentRepo = require('../../src/repositories/assignmentRepository');
const resourceRepo = require('../../src/repositories/resourceRepository');
const { getClient } = require('../../src/repositories/db');
const { routeOrder } = require('../../src/services/orderRoutingService');

const order = {
    order_id: 'DB-UNIQUE-ERROR',
    customer: 'Customer',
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

describe('routing service database error handling', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, 'error').mockImplementation(() => {});
        assignmentRepo.findOrderById.mockResolvedValue(null);
        assignmentRepo.insertOrder.mockResolvedValue(undefined);
        assignmentRepo.insertAssignment.mockRejectedValue(Object.assign(
            new Error('private database detail'),
            { code: '23505', constraint: 'unexpected_unique_constraint' }
        ));
        resourceRepo.getAvailableDrivers.mockResolvedValue([]);
        resourceRepo.getAvailableTrucks.mockResolvedValue([]);
        routingEngine.routeOrder.mockReturnValue({
            success: true,
            pair: {
                driver: { driver_id: 'D1' },
                truck: { truck_id: 'T1' },
                depot: 'DEL',
                total_distance_km: 1,
                estimated_hours: 0.525,
                explanation: 'Selected valid pair'
            }
        });
        routingEngine.checkDrivingHours.mockReturnValue(true);
        getClient.mockResolvedValue({
            query: jest.fn(async sql => {
                if (sql.includes('FROM drivers')) return { rows: [{ on_duty: true }] };
                if (sql.includes('FROM trucks')) return { rows: [{ status: 'available' }] };
                return { rows: [], rowCount: 0 };
            }),
            release: jest.fn()
        });
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('returns a generic 500 instead of treating an unrelated unique violation as a conflict', async () => {
        const result = await routeOrder(order);
        expect(result.statusCode).toBe(500);
        expect(result.body).toEqual({
            error: 'Internal server error',
            message: 'Unable to route order'
        });
        expect(JSON.stringify(result.body)).not.toContain('private database detail');
        expect(getClient).toHaveBeenCalledTimes(1);
    });
});
