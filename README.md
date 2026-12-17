# Furnishka Order Routing API

A Node.js/Express service that assigns a valid driver and truck to delivery orders and stores fleet and assignment state in PostgreSQL.

## Requirements and setup

- Node.js 18 or newer
- PostgreSQL 15 or newer (verified with PostgreSQL 18.3)

Install dependencies and configure a local database:

```sh
npm install
cp .env.example .env
# Set DB_USER (and DB_PASSWORD if your local PostgreSQL role requires one).
# Run this only if order_routing_db does not already exist:
createdb order_routing_db
npm run init-db
npm run seed
```

`.env` supports `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_POOL_MAX`, `PORT`, and `NODE_ENV`. The connection pool defaults to 20 connections. On macOS Homebrew PostgreSQL, `/tmp` is the default Unix socket directory; set `DB_HOST=localhost` if using TCP.

`npm run init-db` creates or updates the schema. `npm run seed` validates all three CSV files, prints each rejected line and reason, and loads only valid rows. The provided data intentionally includes a zero-weight/volume order and a duplicate order ID; these are rejected. **Seeding truncates the assignment, order, truck, and driver tables in the configured database.** Use it only to restore disposable development data; never point it at a database containing data you need to keep. CSV source files are never modified.

The other unusual rows remain valid input records but are not always routable: O0026 exceeds every truck's weight capacity, O0027 requires both refrigeration and hazmat approval, and O0029's long trip estimate exceeds the driver's daily-hour limit. D001 and D002 are off duty, two truck rows are in maintenance, and duplicate driver names are permitted because IDs are the fleet keys.

Start the service with `npm start` (or `npm run dev`). Health check: `GET http://localhost:3000/health`.

## API

Every request and response uses JSON. Coordinates are decimal degrees; cargo weight is kg and volume is m³. Orders require `order_id`, `customer`, `pickup_lat`, `pickup_lon`, `drop_lat`, `drop_lon`, `weight_kg`, `volume_m3`, `temp_controlled`, `hazmat`, and `priority` (`express` or `standard`).

### Health and fleet

```sh
curl http://localhost:3000/health
curl 'http://localhost:3000/drivers?available=true'
curl 'http://localhost:3000/trucks?available=true'
```

`GET /drivers` and `GET /trucks` list the current fleet. Add `?available=true` to exclude off-duty/already-assigned drivers and unavailable/already-assigned trucks.

### Route one order

```sh
curl -X POST http://localhost:3000/orders/route \
  -H 'Content-Type: application/json' \
  -d '{
    "order_id":"WEB-1001",
    "customer":"Northwind",
    "pickup_lat":28.6139,"pickup_lon":77.209,
    "drop_lat":28.7,"drop_lon":77.3,
    "weight_kg":100,"volume_m3":1,
    "temp_controlled":false,"hazmat":false,"priority":"express"
  }'
```

Success returns the order, chosen driver and truck, depot, total distance, estimated hours, assignment state, and an explanation of the selection. Invalid input returns `400`; valid but unroutable orders return `422` with the blocking rule and reason. Repeating an identical order returns the existing assignment (HTTP `200`, `idempotent: true`); reusing its ID with changed details returns `409`.

### Route a batch

`POST /orders/route-batch` accepts a non-empty JSON array of orders using the same schema. Express orders are processed first, preserving original order within each priority. It returns `207 Multi-Status`, per-order outcomes, and succeeded/failed counts.

```sh
curl -X POST http://localhost:3000/orders/route-batch \
  -H 'Content-Type: application/json' \
  -d '[{"order_id":"BATCH-1","customer":"Northwind","pickup_lat":28.6139,"pickup_lon":77.209,"drop_lat":28.7,"drop_lon":77.3,"weight_kg":100,"volume_m3":1,"temp_controlled":false,"hazmat":false,"priority":"express"}]'
```

### Assignments and delivery lifecycle

```sh
curl http://localhost:3000/assignments
curl 'http://localhost:3000/assignments?status=open'
curl http://localhost:3000/assignments/WEB-1001
curl -X DELETE http://localhost:3000/assignments/WEB-1001
curl -X POST http://localhost:3000/assignments/WEB-1001/complete
```

Listing supports an optional `status` filter (`open`, `completed`, or `cancelled`). Lookup returns `404` when no assignment exists. Cancelling an open assignment marks it cancelled and releases its resources; completing one marks it delivered, adds its estimated trip hours to the driver's daily total, and releases the resources. Invalid state transitions return `409`. Both lifecycle operations are transactional.

## Routing rules and choice

The router enforces all eight assignment constraints: available/unassigned truck and on-duty/unassigned driver; weight and volume capacity; refrigeration; both hazmat approvals; HMV licence for GVW above 7,500 kg; same depot; no more than nine daily driving hours; and pickup within 100 km of that depot. Trip distance is depot-to-pickup plus pickup-to-drop haversine distance (Earth radius 6,371 km). Estimated hours are distance / 40 km/h + 0.5 handling hours.

For valid pairs, lower score wins:

```
depot-to-pickup km
+ 0.001 × unused truck kg capacity
+ 1 × unused truck m³ capacity
+ 100 if a reefer is unnecessary
+ 50 if hazmat capability is unnecessary
+ 0.5 × (5 - driver rating)
+ express: additional 0.1 × (5 - driver rating)
```

The score is rounded to three decimals; ties use ascending driver ID, then truck ID. This favours nearby pickups, appropriately sized equipment, and well-rated drivers while avoiding specialist equipment when it is not required. Express gets an additional preference for better-rated drivers.

## Concurrency, persistence, and input assumptions

- An order-ID advisory transaction lock makes simultaneous retries for one order idempotent.
- Candidate driver and truck rows are locked in a consistent order, checked again inside the transaction, and additionally protected by partial unique indexes on open assignments. Conflicting reservations retry against fresh availability.
- A batch is sequential, express-first, and allows partial success. An individual unroutable order does not abort the rest.
- Request validation rejects missing fields, wrong types, whitespace-only or overlong database strings, out-of-range coordinates, non-positive cargo, and unknown priority. Malformed JSON returns `400`; unexpected database failures return a generic `500` without exposing internal details.
- CSV duplicates are rejected after the first valid occurrence. This synthetic input is treated as initial state; rejected records are reported, not silently coerced.
- Assignment state and completed driver hours survive service restarts because PostgreSQL is the source of truth. In-memory request work is not persisted before a successful transaction.

## Tests and sample data

Create the isolated QA test database once, then run all unit and API integration tests:

```sh
# Run only if furnishka_qa_audit does not already exist:
createdb furnishka_qa_audit
npm test
```

Integration tests verify the connected database name before clearing and repopulating only `furnishka_qa_audit`; they refuse to run if the configured application database has that name. They never touch `order_routing_db`. The test pool is intentionally limited to one connection to catch queries that accidentally acquire a second connection while holding a transaction client.

With the API running and the main database seeded, route all order rows in the source CSV through the service:

```sh
npm run route-samples
```

## Next steps

For production use, add authentication and authorization, structured request logging and metrics, configurable routing weights, explicit daily driver-hour rollover, schema migrations, and load tests against a managed PostgreSQL instance.
