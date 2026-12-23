-- Jalankan di database smart_ore (pgAdmin > Query Tool). Aman dijalankan ulang.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_user') THEN
    CREATE USER app_user WITH PASSWORD 'User123';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS orelines (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text UNIQUE NOT NULL,
  location text, pit_code text, int_pit text, elevation text,
  no_oreline int, month text, source text, ore_spotter text,
  created_at timestamptz DEFAULT now()
);

-- Input Data Lapangan (oremined)
CREATE TABLE IF NOT EXISTS entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  oreline_id bigint NOT NULL REFERENCES orelines(id) ON DELETE CASCADE,
  entry_date date NOT NULL, shift text NOT NULL, entry_time time,
  truck_type text NOT NULL, truck_no text NOT NULL,
  material text, destination text, digger text, operator text,
  is_late boolean DEFAULT false,
  saved_at timestamptz DEFAULT now(),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','MATCH','MISMATCH')),
  error_report text
);

-- Input Data Stockpile
CREATE TABLE IF NOT EXISTS stockpile_entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  oreline_id bigint NOT NULL REFERENCES orelines(id) ON DELETE CASCADE,
  entry_date date NOT NULL, shift text NOT NULL, entry_time time,
  truck_type text NOT NULL, truck_no text NOT NULL,
  material text, destination text, ore_checker text,
  is_late boolean DEFAULT false,
  saved_at timestamptz DEFAULT now(),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','MATCH','MISMATCH')),
  error_report text
);
ALTER TABLE stockpile_entries ADD COLUMN IF NOT EXISTS ore_checker text;

-- Data Weighbridge (diisi dari upload file per project: RR, HR, RR UG)
CREATE TABLE IF NOT EXISTS weighbridge_uploads (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project text NOT NULL DEFAULT 'RR',
  file_name text NOT NULL, row_count int,
  uploaded_at timestamptz DEFAULT now()
);
ALTER TABLE weighbridge_uploads ADD COLUMN IF NOT EXISTS project text NOT NULL DEFAULT 'RR';
CREATE TABLE IF NOT EXISTS weighbridge (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  batch_id bigint REFERENCES weighbridge_uploads(id) ON DELETE CASCADE,
  project text NOT NULL DEFAULT 'RR',
  entry_date date NOT NULL, shift text NOT NULL,
  truck_type text NOT NULL, truck_no text NOT NULL,
  netto_kg numeric, raw jsonb,
  saved_at timestamptz DEFAULT now(),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','MATCH','MISMATCH')),
  error_report text
);
ALTER TABLE weighbridge ADD COLUMN IF NOT EXISTS batch_id bigint REFERENCES weighbridge_uploads(id) ON DELETE CASCADE;
ALTER TABLE weighbridge ADD COLUMN IF NOT EXISTS project text NOT NULL DEFAULT 'RR';
ALTER TABLE weighbridge ADD COLUMN IF NOT EXISTS raw jsonb;

CREATE TABLE IF NOT EXISTS options (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  list_key text NOT NULL, value text NOT NULL, sort int DEFAULT 0,
  UNIQUE (list_key, value)
);
CREATE TABLE IF NOT EXISTS users (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'admin'
);
CREATE TABLE IF NOT EXISTS operators (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  surname text,
  nickname text,
  registered_date date
);
CREATE TABLE IF NOT EXISTS ore_checkers (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  surname text,
  nickname text,
  registered_date date
);
ALTER TABLE operators ADD COLUMN IF NOT EXISTS surname text;
ALTER TABLE operators ADD COLUMN IF NOT EXISTS nickname text;
ALTER TABLE operators ADD COLUMN IF NOT EXISTS registered_date date;
ALTER TABLE ore_checkers ADD COLUMN IF NOT EXISTS surname text;
ALTER TABLE ore_checkers ADD COLUMN IF NOT EXISTS nickname text;
ALTER TABLE ore_checkers ADD COLUMN IF NOT EXISTS registered_date date;

CREATE INDEX IF NOT EXISTS idx_entries_key     ON entries (entry_date, shift, truck_type, truck_no);
CREATE INDEX IF NOT EXISTS idx_stockpile_key   ON stockpile_entries (entry_date, shift, truck_type, truck_no);
CREATE INDEX IF NOT EXISTS idx_weighbridge_key ON weighbridge (entry_date, shift, truck_type, truck_no);
CREATE INDEX IF NOT EXISTS idx_weighbridge_proj_key ON weighbridge (project, entry_date, shift, truck_type, truck_no);

GRANT ALL ON SCHEMA public TO app_user;
GRANT ALL ON ALL TABLES IN SCHEMA public TO app_user;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO app_user;

-- Pilihan persen adjustment (dikelola di Aplikasi Pengolahan)
CREATE TABLE IF NOT EXISTS adjust_presets (
  pct numeric(4,2) PRIMARY KEY CHECK (pct > 0 AND pct <= 15)
);
INSERT INTO adjust_presets (pct) VALUES (1), (2), (3) ON CONFLICT DO NOTHING;
-- Hasil adjustment per tanggal, shift, tipe truk
CREATE TABLE IF NOT EXISTS adjustment_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_date date NOT NULL, shift text NOT NULL, truck_type text NOT NULL,
  pct numeric(4,2) NOT NULL CHECK (pct >= 0 AND pct <= 15),
  wmt numeric NOT NULL, dmt numeric NOT NULL,
  created_by text, created_at timestamptz DEFAULT now()
);
-- [UPDATE] Master Tipe Truk & Truck Factor (digabung 1 tabel: kode Input, Hauler, Class CSV 60T/40T/20T, Aliases, & Truck Factor per Material)
CREATE TABLE IF NOT EXISTS truck_types (
  code text PRIMARY KEY,
  hauler_name text NOT NULL,
  wb_class text,
  aliases text[] NOT NULL DEFAULT '{}',
  tf_oxide numeric(8,2),
  tf_transisi numeric(8,2),
  tf_transisi_2 numeric(8,2),
  tf_transisi_ug numeric(8,2),
  tf_fresh numeric(8,2),
  tf_fresh_2 numeric(8,2),
  tf_reclaim numeric(8,2)
);
ALTER TABLE truck_types ADD COLUMN IF NOT EXISTS tf_oxide numeric(8,2);
ALTER TABLE truck_types ADD COLUMN IF NOT EXISTS tf_transisi numeric(8,2);
ALTER TABLE truck_types ADD COLUMN IF NOT EXISTS tf_transisi_2 numeric(8,2);
ALTER TABLE truck_types ADD COLUMN IF NOT EXISTS tf_transisi_ug numeric(8,2);
ALTER TABLE truck_types ADD COLUMN IF NOT EXISTS tf_fresh numeric(8,2);
ALTER TABLE truck_types ADD COLUMN IF NOT EXISTS tf_fresh_2 numeric(8,2);
ALTER TABLE truck_types ADD COLUMN IF NOT EXISTS tf_reclaim numeric(8,2);

-- [BARU] Master Nomor Unit Truk per Tipe Truk (relasi FK 1:N ke truck_types)
CREATE TABLE IF NOT EXISTS trucks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  truck_type_code text NOT NULL REFERENCES truck_types(code) ON DELETE CASCADE,
  truck_no text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (truck_type_code, truck_no)
);
CREATE INDEX IF NOT EXISTS idx_trucks_type ON trucks (truck_type_code);
CREATE INDEX IF NOT EXISTS idx_trucks_no   ON trucks (truck_no);

-- [UPDATE] Data awal (seed) Master Tipe Truk + Truck Factor (1 tabel) dan 106 Unit Truk
INSERT INTO truck_types (
  code, hauler_name, wb_class, aliases,
  tf_oxide, tf_transisi, tf_transisi_2, tf_transisi_ug, tf_fresh, tf_fresh_2, tf_reclaim
) VALUES
  ('VOL',          'ADT VOLVO',    '60T', ARRAY['VOL','ADT VOL','ADT VOLVO','60T','ADT 60T'],                NULL,  50.22, NULL,  NULL, NULL,  NULL,  NULL),
  ('CAT',          'ADT CAT',      '40T', ARRAY['CAT','ADT CAT','40T','ADT 40T'],                            NULL,  37.21, 32.00, NULL, NULL,  NULL,  NULL),
  ('DT AKM',       'DT AKM',       '20T', ARRAY['DT AKM','AKM'],                                             15.00, 21.00, 21.00, NULL, 25.00, 21.00, NULL),
  ('DT FEED',      'DT FEED',      '20T', ARRAY['DT FEED','FEED'],                                           NULL,  20.00, 20.00, NULL, NULL,  NULL,  NULL),
  ('DT UG',        'UT/DT UG',     '20T', ARRAY['DT UG','DT UG/UT','UT/DT UG','DT UT','UG/UT','UG','20T'],   NULL,  20.00, NULL,  NULL, NULL,  NULL,  NULL),
  ('Wheel Loader', 'Wheel Loader', NULL,  ARRAY['WHEEL LOADER','WL'],                                        NULL,   5.70,  5.70, NULL,  6.00,  5.70, NULL)
ON CONFLICT (code) DO UPDATE SET
  hauler_name    = EXCLUDED.hauler_name,
  wb_class       = EXCLUDED.wb_class,
  aliases        = EXCLUDED.aliases,
  tf_oxide       = COALESCE(truck_types.tf_oxide,       EXCLUDED.tf_oxide),
  tf_transisi    = COALESCE(truck_types.tf_transisi,    EXCLUDED.tf_transisi),
  tf_transisi_2  = COALESCE(truck_types.tf_transisi_2,  EXCLUDED.tf_transisi_2),
  tf_transisi_ug = COALESCE(truck_types.tf_transisi_ug, EXCLUDED.tf_transisi_ug),
  tf_fresh       = COALESCE(truck_types.tf_fresh,       EXCLUDED.tf_fresh),
  tf_fresh_2     = COALESCE(truck_types.tf_fresh_2,     EXCLUDED.tf_fresh_2),
  tf_reclaim     = COALESCE(truck_types.tf_reclaim,     EXCLUDED.tf_reclaim);

-- Migrasi otomatis jika tabel lama truck_factors masih ada di database, lalu hapus tabel lama
DO $$ BEGIN
  IF to_regclass('public.truck_factors') IS NOT NULL THEN
    UPDATE truck_types tt SET
      tf_oxide       = COALESCE((SELECT factor FROM truck_factors f WHERE f.truck_type_code = tt.code AND lower(trim(f.material)) = 'oxide' LIMIT 1), tt.tf_oxide),
      tf_transisi    = COALESCE((SELECT factor FROM truck_factors f WHERE f.truck_type_code = tt.code AND lower(trim(f.material)) = 'transisi' LIMIT 1), tt.tf_transisi),
      tf_transisi_2  = COALESCE((SELECT factor FROM truck_factors f WHERE f.truck_type_code = tt.code AND lower(trim(f.material)) = 'transisi 2' LIMIT 1), tt.tf_transisi_2),
      tf_transisi_ug = COALESCE((SELECT factor FROM truck_factors f WHERE f.truck_type_code = tt.code AND lower(trim(f.material)) = 'transisi ug' LIMIT 1), tt.tf_transisi_ug),
      tf_fresh       = COALESCE((SELECT factor FROM truck_factors f WHERE f.truck_type_code = tt.code AND lower(trim(f.material)) = 'fresh' LIMIT 1), tt.tf_fresh),
      tf_fresh_2     = COALESCE((SELECT factor FROM truck_factors f WHERE f.truck_type_code = tt.code AND lower(trim(f.material)) = 'fresh 2' LIMIT 1), tt.tf_fresh_2),
      tf_reclaim     = COALESCE((SELECT factor FROM truck_factors f WHERE f.truck_type_code = tt.code AND lower(trim(f.material)) = 'reclaim' LIMIT 1), tt.tf_reclaim);
    DROP TABLE truck_factors;
  END IF;
END $$;

INSERT INTO trucks (truck_type_code, truck_no) VALUES
  -- ADT VOLVO (VOL / 60T) - 12 unit
  ('VOL','TD 9173'),('VOL','TD 9174'),('VOL','TD 9175'),('VOL','TD 9176'),
  ('VOL','TD 9177'),('VOL','TD 9178'),('VOL','TD 9181'),('VOL','TD 9182'),
  ('VOL','TD 9183'),('VOL','TD 9192'),('VOL','TD 9193'),('VOL','TD 9194'),
  -- ADT CAT (CAT / 40T) - 17 unit
  ('CAT','TD 9051'),('CAT','TD 9052'),('CAT','TD 9055'),('CAT','TD 9058'),
  ('CAT','TD 9073'),('CAT','TD 9074'),('CAT','TD 9075'),('CAT','TD 9076'),
  ('CAT','TD 9077'),('CAT','TD 9210'),('CAT','TD 9211'),('CAT','TD 9212'),
  ('CAT','TD 9213'),('CAT','TD 9231'),('CAT','TD 9232'),('CAT','TD 9233'),
  ('CAT','TD 9234'),
  -- DT UG (UT/DT UG / 20T) - 7 unit
  ('DT UG','UT1008MUG'),('DT UG','UT1009MUG'),('DT UG','UT1012MUG'),
  ('DT UG','UT1013MUG'),('DT UG','UT1014MUG'),('DT UG','UT1015MUG'),
  ('DT UG','UT1016MUG'),
  -- DT AKM - 35 unit
  ('DT AKM','DT 9027 LIN'),('DT AKM','DT 9029 LIN'),('DT AKM','DT 9032 LIN'),
  ('DT AKM','DT 9044 LIN'),('DT AKM','DT 9045 LIN'),('DT AKM','DT 9046 LIN'),
  ('DT AKM','DT 9041 LIN'),('DT AKM','DT 9042 LIN'),('DT AKM','DT 9077 LIN'),
  ('DT AKM','DT 9020 LIN'),('DT AKM','DT 39 AKM'),('DT AKM','DT 40 AKM'),
  ('DT AKM','DT 41 AKM'),('DT AKM','DT 42 AKM'),('DT AKM','DT 43 AKM'),
  ('DT AKM','DT 46 AKM'),('DT AKM','DT 47 AKM'),('DT AKM','DT 48 AKM'),
  ('DT AKM','DT 49 AKM'),('DT AKM','DT 50 AKM'),('DT AKM','DT 51 AKM'),
  ('DT AKM','DT 52 AKM'),('DT AKM','DT 53 AKM'),('DT AKM','DT 54 AKM'),
  ('DT AKM','DT 55 AKM'),('DT AKM','DT 60 AKM'),('DT AKM','DT 61 AKM'),
  ('DT AKM','DT 62 AKM'),('DT AKM','DT 63 AKM'),('DT AKM','DT 64 AKM'),
  ('DT AKM','DT 65 AKM'),('DT AKM','DT 66 AKM'),('DT AKM','DT 67 AKM'),
  ('DT AKM','DT 68 AKM'),('DT AKM','DT 69 AKM'),
  -- DT FEED - 35 unit
  ('DT FEED','DT 9027 LIN'),('DT FEED','DT 9029 LIN'),('DT FEED','DT 9032 LIN'),
  ('DT FEED','DT 9044 LIN'),('DT FEED','DT 9045 LIN'),('DT FEED','DT 9046 LIN'),
  ('DT FEED','DT 9041 LIN'),('DT FEED','DT 9042 LIN'),('DT FEED','DT 9077 LIN'),
  ('DT FEED','DT 9020 LIN'),('DT FEED','DT 39 AKM'),('DT FEED','DT 40 AKM'),
  ('DT FEED','DT 41 AKM'),('DT FEED','DT 42 AKM'),('DT FEED','DT 43 AKM'),
  ('DT FEED','DT 46 AKM'),('DT FEED','DT 47 AKM'),('DT FEED','DT 48 AKM'),
  ('DT FEED','DT 49 AKM'),('DT FEED','DT 50 AKM'),('DT FEED','DT 51 AKM'),
  ('DT FEED','DT 52 AKM'),('DT FEED','DT 53 AKM'),('DT FEED','DT 54 AKM'),
  ('DT FEED','DT 55 AKM'),('DT FEED','DT 60 AKM'),('DT FEED','DT 61 AKM'),
  ('DT FEED','DT 62 AKM'),('DT FEED','DT 63 AKM'),('DT FEED','DT 64 AKM'),
  ('DT FEED','DT 65 AKM'),('DT FEED','DT 66 AKM'),('DT FEED','DT 67 AKM'),
  ('DT FEED','DT 68 AKM'),('DT FEED','DT 69 AKM')
ON CONFLICT (truck_type_code, truck_no) DO NOTHING;

-- [BARU] Seed awal daftar pilihan form (options) agar langsung tampil lengkap di pgAdmin (aman jika sudah pernah diedit)
INSERT INTO options (list_key, value, sort) VALUES
  ('locations', 'River Reef', 0),
  ('locations', 'Hill Reef', 1),
  ('locations', 'River Reef UG', 2),
  ('intPits',   'rr', 0),
  ('intPits',   'hr', 1),
  ('months',    'jan', 0), ('months', 'feb', 1), ('months', 'mar', 2), ('months', 'apr', 3),
  ('months',    'may', 4), ('months', 'jun', 5), ('months', 'jul', 6), ('months', 'aug', 7),
  ('months',    'sept', 8), ('months', 'oct', 9), ('months', 'nov', 10), ('months', 'dec', 11),
  ('shifts',    'DS', 0),
  ('shifts',    'NS', 1),
  ('materials', 'Oxide', 0),
  ('materials', 'Transisi', 1),
  ('materials', 'Transisi 2', 2),
  ('materials', 'Transisi UG', 3),
  ('materials', 'Fresh', 4),
  ('materials', 'Fresh 2', 5),
  ('materials', 'Reclaim', 6),
  ('dest',      'F1', 0), ('dest', 'F2', 1), ('dest', 'F3', 2), ('dest', 'F4', 3),
  ('dest',      'F5', 4), ('dest', 'F6', 5), ('dest', 'LGSP', 6), ('dest', 'LGM UG', 7), ('dest', 'RIM', 8),
  ('diggers',   'None', 0), ('diggers', 'EX 03', 1), ('diggers', 'EX 19', 2), ('diggers', 'EX 20', 3),
  ('diggers',   'EX 24', 4), ('diggers', 'BR 02', 5), ('diggers', 'BR 38', 6), ('diggers', 'BR 39', 7),
  ('diggers',   'EX 9105', 8), ('diggers', 'EX 9101', 9), ('diggers', 'EX 9103', 10), ('diggers', 'EX 9102', 11),
  ('diggers',   'EX 9221', 12), ('diggers', 'EX 9220', 13), ('diggers', 'EX 7097', 14), ('diggers', 'EX 9226', 15)
ON CONFLICT (list_key, value) DO NOTHING;

-- [BARU] Data Survey Periode LGSP (Gabungan) & RIM (Rentang Tanggal Custom) untuk Adjustment Final
CREATE TABLE IF NOT EXISTS lgsp_weekly_surveys (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  scope text NOT NULL DEFAULT 'LGSP',
  week_start date NOT NULL,
  week_end date NOT NULL,
  volume numeric(14,4) NOT NULL,
  density numeric(10,4) NOT NULL,
  survey_tonnage numeric(14,4) NOT NULL,
  prev_stock_tonnage numeric(14,4) NOT NULL DEFAULT 0,
  diff_tonnage numeric(14,4) NOT NULL,
  truck_factors jsonb,
  updated_at timestamptz DEFAULT now(),
  UNIQUE (scope, week_start)
);
ALTER TABLE lgsp_weekly_surveys ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'LGSP';
ALTER TABLE lgsp_weekly_surveys ADD COLUMN IF NOT EXISTS truck_factors jsonb;

-- [BARU] Pengaturan Moisture Content (MC%) ROMPAD per Project/Bucket & Bulan + snapshot Truck Factor
CREATE TABLE IF NOT EXISTS rompad_mc_settings (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bucket text NOT NULL,
  month_ym text NOT NULL,
  mc_pct numeric(6,3) NOT NULL DEFAULT 4 CHECK (mc_pct >= 0 AND mc_pct <= 100),
  truck_factors jsonb,
  updated_at timestamptz DEFAULT now(),
  UNIQUE (bucket, month_ym)
);

GRANT ALL ON ALL TABLES IN SCHEMA public TO app_user;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO app_user;

-- Serahkan kepemilikan tabel ke app_user agar migrasi aplikasi (ALTER TABLE) tidak ditolak
ALTER TABLE IF EXISTS orelines OWNER TO app_user;
ALTER TABLE IF EXISTS entries OWNER TO app_user;
ALTER TABLE IF EXISTS stockpile_entries OWNER TO app_user;
ALTER TABLE IF EXISTS weighbridge_uploads OWNER TO app_user;
ALTER TABLE IF EXISTS weighbridge OWNER TO app_user;
ALTER TABLE IF EXISTS options OWNER TO app_user;
ALTER TABLE IF EXISTS users OWNER TO app_user;
ALTER TABLE IF EXISTS operators OWNER TO app_user;
ALTER TABLE IF EXISTS ore_checkers OWNER TO app_user;
ALTER TABLE IF EXISTS adjust_presets OWNER TO app_user;
ALTER TABLE IF EXISTS adjustment_runs OWNER TO app_user;
ALTER TABLE IF EXISTS truck_types OWNER TO app_user;
ALTER TABLE IF EXISTS trucks OWNER TO app_user;
ALTER TABLE IF EXISTS lgsp_weekly_surveys OWNER TO app_user;
ALTER TABLE IF EXISTS rompad_mc_settings OWNER TO app_user;
