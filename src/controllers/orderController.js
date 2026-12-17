/**
 * Order routing controller
 */
const orderRoutingService = require('../services/orderRoutingService');

async function routeOrder(req, res) {
    try {
        const result = await orderRoutingService.routeOrder(req.body);
        return res.status(result.statusCode).json(result.body);
    } catch (err) {
        console.error('Route order failed:', err);
        return res.status(500).json({
            error: 'Internal server error',
            message: 'Unable to route order'
        });
    }
}

async function routeBatch(req, res) {
    try {
        const result = await orderRoutingService.routeBatch(req.body);
        return res.status(result.statusCode).json(result.body);
    } catch (err) {
        console.error('Route batch failed:', err);
        return res.status(500).json({
            error: 'Internal server error',
            message: 'Unable to route batch'
        });
    }
}

module.exports = { routeOrder, routeBatch };
