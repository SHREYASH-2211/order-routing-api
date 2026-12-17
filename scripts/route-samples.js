#!/usr/bin/env node
require('dotenv').config();
const path = require('path');
const { parseCsv, parseOrder } = require('./seed');

async function main() {
    const port = Number(process.env.PORT || 3000);
    const orders = parseCsv(path.join(__dirname, '..', 'data', 'orders.csv'))
        .filter(record => record.values)
        .map(record => parseOrder(record.values));
    const results = [];

    for (const order of orders) {
        const response = await fetch(`http://127.0.0.1:${port}/orders/route`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(order)
        });
        const body = await response.json();
        results.push({ order_id: order.order_id, status: response.status, body });
        console.log(`${order.order_id}: HTTP ${response.status}`);
        if (body.assignment_status) {
            console.log(`  Assigned ${body.driver.driver_id} / ${body.truck.truck_id}; ${body.estimated_hours} hours`);
        } else if (Array.isArray(body.reasons)) {
            for (const reason of body.reasons) console.log(`  - ${reason}`);
        } else if (body.details) {
            for (const [field, reason] of Object.entries(body.details)) {
                console.log(`  - ${field}: ${reason}`);
            }
        } else if (body.message || body.error) {
            console.log(`  - ${body.message || body.error}`);
        }
    }

    const routed = results.filter(result => result.status === 200).length;
    const statusCounts = results.reduce((counts, result) => {
        counts[result.status] = (counts[result.status] || 0) + 1;
        return counts;
    }, {});
    const count = status => statusCounts[status] || 0;
    console.log(
        `\nSample run complete: ${routed}/${results.length} routed; ` +
        `${count(422)} unroutable, ${count(400)} invalid, ${count(409)} conflicts, ` +
        `${results.filter(result => result.status >= 500).length} server errors.`
    );
    if (results.some(result => result.status >= 500)) process.exitCode = 1;
}

main().catch(error => {
    console.error(`Could not route sample orders: ${error.message}`);
    process.exitCode = 1;
});
