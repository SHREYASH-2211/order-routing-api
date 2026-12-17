-- Order Routing API Database Schema
-- PostgreSQL relational schema for drivers, trucks, orders and assignments

-- Enable UUID extension (not strictly needed; we use string IDs)
-- No extensions required for this schema.

-- =====================================================================
-- Orders table (sample routing input; created at request time)
-- =====================================================================
CREATE TABLE IF NOT EXISTS orders (
    order_id      VARCHAR(20)   PRIMARY KEY,
    customer      VARCHAR(100)  NOT NULL,
    pickup_lat    NUMERIC       NOT NULL CHECK (pickup_lat BETWEEN -90 AND 90),
    pickup_lon    NUMERIC       NOT NULL CHECK (pickup_lon BETWEEN -180 AND 180),
    drop_lat      NUMERIC       NOT NULL CHECK (drop_lat BETWEEN -90 AND 90),
    drop_lon      NUMERIC       NOT NULL CHECK (drop_lon BETWEEN -180 AND 180),
    weight_kg     NUMERIC       NOT NULL CHECK (weight_kg > 0),
    volume_m3     NUMERIC       NOT NULL CHECK (volume_m3 > 0),
    temp_controlled BOOLEAN    NOT NULL DEFAULT false,
    hazmat        BOOLEAN       NOT NULL DEFAULT false,
    priority      VARCHAR(20)   NOT NULL CHECK (priority IN ('express', 'standard')),
    created_at    TIMESTAMP     NOT NULL DEFAULT NOW()
);

-- =====================================================================
-- Drivers table
-- =====================================================================
CREATE TABLE IF NOT EXISTS drivers (
    driver_id    VARCHAR(20)   PRIMARY KEY,
    name         VARCHAR(100)  NOT NULL,
    licence_class VARCHAR(10)  NOT NULL CHECK (licence_class IN ('LMV', 'HMV')),
    hazmat_certified BOOLEAN   NOT NULL DEFAULT false,
    depot        VARCHAR(10)   NOT NULL,
    hours_driven_today NUMERIC(10,4) NOT NULL DEFAULT 0 CHECK (hours_driven_today >= 0),
    on_duty      BOOLEAN       NOT NULL DEFAULT true,
    rating       DECIMAL(3,2)  NOT NULL DEFAULT 1.0 CHECK (rating >= 1.0 AND rating <= 5.0)
);

ALTER TABLE drivers
    ALTER COLUMN hours_driven_today TYPE NUMERIC(10,4);

CREATE INDEX IF NOT EXISTS idx_drivers_depot ON drivers(depot);
CREATE INDEX IF NOT EXISTS idx_drivers_on_duty ON drivers(on_duty);

-- =====================================================================
-- Trucks table
-- =====================================================================
CREATE TABLE IF NOT EXISTS trucks (
    truck_id         VARCHAR(20)   PRIMARY KEY,
    type             VARCHAR(20)   NOT NULL,
    capacity_kg      DECIMAL(10,2) NOT NULL CHECK (capacity_kg > 0),
    capacity_m3      DECIMAL(10,2) NOT NULL CHECK (capacity_m3 > 0),
    gvw_kg           DECIMAL(10,2) NOT NULL CHECK (gvw_kg > 0),
    refrigerated     BOOLEAN       NOT NULL DEFAULT false,
    hazmat_approved  BOOLEAN       NOT NULL DEFAULT false,
    depot            VARCHAR(10)   NOT NULL,
    status           VARCHAR(20)   NOT NULL CHECK (status IN ('available', 'maintenance'))
);

CREATE INDEX IF NOT EXISTS idx_trucks_depot ON trucks(depot);
CREATE INDEX IF NOT EXISTS idx_trucks_status ON trucks(status);

-- =====================================================================
-- Assignments table
-- =====================================================================
CREATE TABLE IF NOT EXISTS assignments (
    assignment_id SERIAL      PRIMARY KEY,
    order_id      VARCHAR(20)   NOT NULL REFERENCES orders(order_id) ON DELETE CASCADE,
    driver_id     VARCHAR(20)   NOT NULL REFERENCES drivers(driver_id),
    truck_id      VARCHAR(20)   NOT NULL REFERENCES trucks(truck_id),
    depot         VARCHAR(10)   NOT NULL,
    total_distance_km DECIMAL(10,4) NOT NULL,
    estimated_hours DECIMAL(10,4) NOT NULL,
    status        VARCHAR(20)   NOT NULL DEFAULT 'open',
    created_at    TIMESTAMP     NOT NULL DEFAULT NOW(),
    completed_at  TIMESTAMP,
    cancelled_at  TIMESTAMP,
    explanation   TEXT,

    CONSTRAINT assignments_status_enum CHECK (status IN ('open', 'completed', 'cancelled'))
);

-- Partial unique indexes: only one OPEN assignment per driver and per truck
CREATE UNIQUE INDEX IF NOT EXISTS idx_driver_open_unique ON assignments(driver_id) WHERE status = 'open';
CREATE UNIQUE INDEX IF NOT EXISTS idx_truck_open_unique ON assignments(truck_id) WHERE status = 'open';
CREATE UNIQUE INDEX IF NOT EXISTS idx_order_open_unique ON assignments(order_id) WHERE status = 'open';

-- Index for lookups
CREATE INDEX IF NOT EXISTS idx_assignments_order ON assignments(order_id);
CREATE INDEX IF NOT EXISTS idx_assignments_status ON assignments(status);

-- A driver can only complete once (hours added once) — enforced by application logic + status transition

-- =====================================================================
-- End of schema
-- =====================================================================
