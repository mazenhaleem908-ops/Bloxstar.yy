-- BloxStar production schema (plain PostgreSQL, no Supabase).
-- The browser NEVER connects here; only the API functions do, with DATABASE_URL.

CREATE TABLE IF NOT EXISTS products (
  id          integer PRIMARY KEY,
  game        text    NOT NULL,
  name        text    NOT NULL,
  price       numeric(10,2) NOT NULL CHECK (price >= 0),
  tier        text,
  category    text,
  available   boolean NOT NULL DEFAULT true,
  image       text,
  stock       integer NOT NULL DEFAULT 0 CHECK (stock >= 0),
  reserved    integer NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS products_game_idx ON products (game);

CREATE TABLE IF NOT EXISTS admin_emails (
  email      text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS otp_codes (
  id          bigserial PRIMARY KEY,
  email       text NOT NULL,
  code_hash   text NOT NULL,
  attempts    integer NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  expires_at  timestamptz NOT NULL,
  ip          text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS otp_email_idx ON otp_codes (lower(email), created_at DESC);

CREATE TABLE IF NOT EXISTS rate_events (
  id         bigserial PRIMARY KEY,
  kind       text NOT NULL,
  subject    text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rate_lookup_idx ON rate_events (kind, subject, created_at DESC);

CREATE TABLE IF NOT EXISTS sessions (
  id         bigserial PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  email      text NOT NULL,
  is_admin   boolean NOT NULL DEFAULT false,
  ip         text,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_email_idx ON sessions (lower(email));

CREATE TABLE IF NOT EXISTS orders (
  code            char(6) PRIMARY KEY,
  intent_id       text NOT NULL UNIQUE,           -- replay protection
  status          text NOT NULL DEFAULT 'pending_payment'
                  CHECK (status IN ('pending_payment','confirmed','cancelled')),
  paid            boolean NOT NULL DEFAULT false,
  stock_deducted  boolean NOT NULL DEFAULT false,
  stock_restored  boolean NOT NULL DEFAULT false,
  reserved_active boolean NOT NULL DEFAULT true,
  game            text,
  roblox_user     text,
  email           text,
  account         text,
  subtotal        numeric(10,2) NOT NULL,
  fee             numeric(10,2) NOT NULL,
  total           numeric(10,2) NOT NULL,
  payment_method  text NOT NULL DEFAULT 'Visa / Card (MoonPay)',
  data            jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip              text,
  confirmed_by    text,
  confirmed_at    timestamptz,
  cancelled_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS orders_email_idx ON orders (lower(email));
CREATE INDEX IF NOT EXISTS orders_created_idx ON orders (created_at DESC);

CREATE TABLE IF NOT EXISTS order_items (
  id         bigserial PRIMARY KEY,
  order_code char(6) NOT NULL REFERENCES orders(code) ON DELETE CASCADE,
  product_id integer NOT NULL REFERENCES products(id),
  name       text NOT NULL,
  qty        integer NOT NULL CHECK (qty > 0),
  unit_price numeric(10,2) NOT NULL,
  line_total numeric(10,2) NOT NULL
);
CREATE INDEX IF NOT EXISTS order_items_order_idx ON order_items (order_code);

CREATE TABLE IF NOT EXISTS email_log (
  id          bigserial PRIMARY KEY,
  recipient   text NOT NULL,
  subject     text,
  kind        text,
  provider    text NOT NULL DEFAULT 'resend',
  status      text NOT NULL,
  provider_id text,
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS abandoned_carts (
  id         bigserial PRIMARY KEY,
  email      text NOT NULL,
  items      jsonb NOT NULL DEFAULT '[]'::jsonb,
  subtotal   numeric(10,2) NOT NULL DEFAULT 0,
  notified_at timestamptz,
  ip         text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS abandoned_email_idx ON abandoned_carts (lower(email), created_at DESC);

CREATE TABLE IF NOT EXISTS order_events (
  id         bigserial PRIMARY KEY,
  order_code char(6),
  kind       text NOT NULL,
  detail     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_events_order_idx ON order_events (order_code, created_at DESC);
