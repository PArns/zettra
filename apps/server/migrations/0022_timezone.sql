-- The local day "bis Freitag" and "morgen" are counted in: the tenant's zone, a person may override
-- it (set from the browser). Typed, because dates are resolved against it (invariant 12).
alter table tenant add column timezone text not null default 'Europe/Berlin';
alter table app_user add column timezone text;
