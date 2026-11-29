-- Puna marža 12% na svim kategorijama. Donja granica u competitor režimu
-- ostaje marža minus competitor_margin_drop (0.02), dakle 10%.

update categories
set
  marza_huf = 1.120,
  marza_bih = 1.120,
  updated_at = now()
where marza_huf is distinct from 1.120
   or marza_bih is distinct from 1.120;

alter table categories
  alter column marza_huf set default 1.120,
  alter column marza_bih set default 1.120;

update app_settings
set default_marza = 1.120
where default_marza is distinct from 1.120;
