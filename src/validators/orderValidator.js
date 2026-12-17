/**
 * Zod schemas and validation for orders.
 * Validates all order fields per the assignment requirements:
 * - Missing required fields
 * - Empty order IDs
 * - Zero or negative weight / volume
 * - Invalid latitude and longitude
 * - Incorrect data types
 * - Invalid boolean values
 * - Unknown priority values
 */
const { z } = require('zod');

const latSchema = z.number().finite().min(-90).max(90);
const lonSchema = z.number().finite().min(-180).max(180);

const orderSchema = z.object({
    order_id: z.string({ required_error: 'Missing required field: order_id' })
        .trim()
        .min(1, 'Order ID must not be empty')
        .refine(value => Array.from(value).length <= 20, 'Order ID must be at most 20 characters'),
    customer: z.string({ required_error: 'Missing required field: customer' })
        .trim()
        .min(1, 'Customer must not be empty')
        .refine(value => Array.from(value).length <= 100, 'Customer must be at most 100 characters'),
    pickup_lat: latSchema,
    pickup_lon: lonSchema,
    drop_lat: latSchema,
    drop_lon: lonSchema,
    weight_kg: z.number({ required_error: 'Missing required field: weight_kg' }).finite()
        .positive('weight_kg must be greater than zero'),
    volume_m3: z.number({ required_error: 'Missing required field: volume_m3' }).finite()
        .positive('volume_m3 must be greater than zero'),
    temp_controlled: z.boolean({ required_error: 'Missing required field: temp_controlled' }),
    hazmat: z.boolean({ required_error: 'Missing required field: hazmat' }),
    priority: z.string({ required_error: 'Missing required field: priority' })
        .trim()
        .refine(value => Array.from(value).length <= 20, 'Priority must be at most 20 characters')
        .refine(v => v === 'express' || v === 'standard', 'priority must be "express" or "standard"')
});

/**
 * Validate a single order object (already parsed from JSON body).
 * @param {object} order - order object
 * @returns {{ success: true, value: object } | { success: false, errors: object }}
 */
function validateOrder(order) {
    const result = orderSchema.safeParse(order);
    if (result.success) {
        return { success: true, value: result.data };
    }
    return { success: false, errors: result.error };
}

module.exports = { orderSchema, validateOrder };
