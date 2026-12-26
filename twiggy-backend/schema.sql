CREATE TABLE IF NOT EXISTS restaurants (
 id text PRIMARY KEY, city text NOT NULL, record jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS by_city ON restaurants(city);
CREATE TABLE IF NOT EXISTS dishes (
 id text PRIMARY KEY, restaurant_id text NOT NULL REFERENCES restaurants, record jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS by_restaurant ON dishes(restaurant_id);
CREATE TABLE IF NOT EXISTS users (
 id uuid PRIMARY KEY, email text UNIQUE, password_hash text, profile jsonb NOT NULL,
 cart jsonb NOT NULL DEFAULT '{}', revision integer NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sessions (
 digest text PRIMARY KEY, owner uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 expires timestamptz NOT NULL DEFAULT now()+interval '24 hours'
);
CREATE TABLE IF NOT EXISTS previews (
 owner uuid PRIMARY KEY REFERENCES users, id uuid UNIQUE NOT NULL,
 revision integer NOT NULL, snapshot jsonb NOT NULL, expires timestamptz NOT NULL,
 challenged boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS orders (
 id uuid PRIMARY KEY, owner uuid NOT NULL REFERENCES users, snapshot jsonb NOT NULL,
 status text NOT NULL CHECK(status IN ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS history ON orders(owner,created_at DESC);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_statuses jsonb NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS active_delivery_orders ON orders(id) WHERE status NOT IN ('DELIVERED','CANCELLED');
CREATE TABLE IF NOT EXISTS genie_threads (
 owner uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 thread uuid NOT NULL, state jsonb NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(owner,thread)
);
CREATE TABLE IF NOT EXISTS group_carts (
 id uuid PRIMARY KEY, host uuid NOT NULL REFERENCES users,
 invite uuid UNIQUE NOT NULL, expires timestamptz NOT NULL DEFAULT now()+interval '2 hours',
 revision integer NOT NULL DEFAULT 0, members jsonb NOT NULL,
 placed uuid REFERENCES orders, closed boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS search_embeddings (
  fingerprint text PRIMARY KEY,
  vector jsonb NOT NULL
);
