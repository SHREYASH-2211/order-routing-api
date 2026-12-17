/**
 * Assignment lifecycle controller.
 */
const assignmentRepo = require('../repositories/assignmentRepository');
const { getClient } = require('../repositories/db');

async function listAssignments(req, res) {
    try {
        const assignments = await assignmentRepo.listAssignments({ status: req.query.status });
        return res.json({ assignments });
    } catch (err) {
        return internalError(res, err, 'List assignments');
    }
}

async function getAssignmentByOrderId(req, res) {
    try {
        const orderId = req.params.order_id;
        const assignment = await assignmentRepo.findAssignmentByOrderId(orderId);
        if (!assignment) {
            return res.status(404).json({ error: 'Assignment not found', order_id: orderId });
        }
        return res.json(assignment);
    } catch (err) {
        return internalError(res, err, 'Get assignment');
    }
}

async function cancelAssignment(req, res) {
    return transitionAssignment(req, res, 'cancel');
}

async function completeAssignment(req, res) {
    return transitionAssignment(req, res, 'complete');
}

async function transitionAssignment(req, res, action) {
    const orderId = req.params.order_id;
    let client;
    try {
        const assignment = await assignmentRepo.findAssignmentByOrderId(orderId);
        if (!assignment) {
            return res.status(404).json({ error: 'Assignment not found', order_id: orderId });
        }

        client = await getClient();
        await client.query('BEGIN');
        if (action === 'cancel') {
            await assignmentRepo.cancelAssignment(client, assignment.assignment_id);
        } else {
            await assignmentRepo.completeAssignment(client, assignment.assignment_id);
        }
        await client.query('COMMIT');

        const updated = await assignmentRepo.findAssignmentByOrderId(orderId, client);
        return res.json(updated);
    } catch (err) {
        if (client) await rollback(client);
        if (err.message === 'Assignment not found') {
            return res.status(404).json({ error: err.message, order_id: orderId });
        }
        if (err.message.startsWith(`Cannot ${action}`)) {
            return res.status(409).json({ error: err.message, order_id: orderId });
        }
        return internalError(res, err, `${action} assignment`);
    } finally {
        client?.release();
    }
}

async function rollback(client) {
    try {
        await client.query('ROLLBACK');
    } catch (err) {
        console.error('Assignment transaction rollback failed:', err);
    }
}

function internalError(res, err, operation) {
    console.error(`${operation} failed:`, err);
    return res.status(500).json({
        error: 'Internal server error',
        message: 'Unable to process assignment request'
    });
}

module.exports = { listAssignments, getAssignmentByOrderId, cancelAssignment, completeAssignment };
