/**
 * Route definitions.
 */
const express = require('express');
const router = express.Router();
const { health } = require('./controllers/healthController');
const { routeOrder, routeBatch } = require('./controllers/orderController');
const {
    listAssignments,
    getAssignmentByOrderId,
    cancelAssignment,
    completeAssignment
} = require('./controllers/assignmentController');
const { getDrivers, getTrucks, getAvailableDrivers, getAvailableTrucks } = require('./repositories/resourceRepository');

// Health
router.get('/health', health);

// Drivers - optional ?available=true filter
router.get('/drivers', async (req, res) => {
    try {
        const onlyAvailable = req.query.available === 'true';
        const drivers = onlyAvailable ? await getAvailableDrivers() : await getDrivers(false);
        return res.json({ drivers });
    } catch (err) {
        console.error('List drivers failed:', err);
        return res.status(500).json({ error: 'Internal server error', message: 'Unable to list drivers' });
    }
});

// Trucks - optional ?available=true filter
router.get('/trucks', async (req, res) => {
    try {
        const onlyAvailable = req.query.available === 'true';
        const trucks = onlyAvailable ? await getAvailableTrucks() : await getTrucks(false);
        return res.json({ trucks });
    } catch (err) {
        console.error('List trucks failed:', err);
        return res.status(500).json({ error: 'Internal server error', message: 'Unable to list trucks' });
    }
});

// Order routing
router.post('/orders/route', routeOrder);
router.post('/orders/route-batch', routeBatch);

// Assignments
router.get('/assignments', listAssignments);
router.get('/assignments/:order_id', getAssignmentByOrderId);
router.delete('/assignments/:order_id', cancelAssignment);
router.post('/assignments/:order_id/complete', completeAssignment);

module.exports = router;
