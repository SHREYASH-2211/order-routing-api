jest.mock('../../src/repositories/assignmentRepository', () => ({
    listAssignments: jest.fn(),
    findAssignmentByOrderId: jest.fn(),
    cancelAssignment: jest.fn(),
    completeAssignment: jest.fn()
}));
jest.mock('../../src/repositories/db', () => ({
    getClient: jest.fn()
}));

const assignmentRepo = require('../../src/repositories/assignmentRepository');
const { getClient } = require('../../src/repositories/db');
const controller = require('../../src/controllers/assignmentController');

function response() {
    return {
        status: jest.fn().mockReturnThis(),
        json: jest.fn().mockReturnThis()
    };
}

describe('assignment controller error handling', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('returns a sanitized 500 for an unexpected database error, not a misleading 404', async () => {
        const client = {
            query: jest.fn().mockResolvedValue({}),
            release: jest.fn()
        };
        assignmentRepo.findAssignmentByOrderId.mockResolvedValue({
            assignment_id: 1,
            order_id: 'DB-ERROR'
        });
        assignmentRepo.cancelAssignment.mockRejectedValue(
            new Error('permission denied for table assignments: private database detail')
        );
        getClient.mockResolvedValue(client);

        const res = response();
        await controller.cancelAssignment({ params: { order_id: 'DB-ERROR' } }, res);

        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith({
            error: 'Internal server error',
            message: 'Unable to process assignment request'
        });
        expect(JSON.stringify(res.json.mock.calls)).not.toContain('private database detail');
        expect(client.release).toHaveBeenCalled();
    });
});
