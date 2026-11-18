export const rateSchema=`CREATE TABLE IF NOT EXISTS public_api_limits(client TEXT PRIMARY KEY,hits INT NOT NULL,reset_at TIMESTAMPTZ NOT NULL);
CREATE INDEX IF NOT EXISTS public_api_limits_expiry ON public_api_limits(reset_at);`;
