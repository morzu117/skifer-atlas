-- atlas: revenu-net v4, fabric
WITH n01 AS (
  SELECT
    facture_id AS facture_id,
    commande_id AS commande_id,
    entite AS entite,
    statut AS statut,
    date_facture AS date_facture,
    montant_ttc AS montant_ttc,
    montant_taxes AS montant_taxes,
    avoirs AS avoirs
  FROM gold.finance.fact_facturation
), n02 AS (
  SELECT
    facture_id AS facture_id,
    commande_id AS commande_id,
    entite AS entite,
    statut AS statut,
    date_facture AS date_facture,
    montant_ttc AS montant_ttc,
    montant_taxes AS montant_taxes,
    avoirs AS avoirs
  FROM n01
  WHERE
    statut = 'validée'
), n03 AS (
  SELECT
    facture_id AS facture_id,
    commande_id AS commande_id,
    entite AS entite,
    statut AS statut,
    date_facture AS date_facture,
    montant_ttc AS montant_ttc,
    montant_taxes AS montant_taxes,
    avoirs AS avoirs,
    montant_ttc - montant_taxes - avoirs AS montant_ht
  FROM n02
), n06 AS (
  SELECT
    date_jour AS date_jour,
    date_comptable AS date_comptable
  FROM gold.finance.dim_date
), n07 AS (
  SELECT
    l.facture_id AS facture_id,
    l.commande_id AS commande_id,
    l.entite AS entite,
    l.statut AS statut,
    l.date_facture AS date_facture,
    l.montant_ttc AS montant_ttc,
    l.montant_taxes AS montant_taxes,
    l.avoirs AS avoirs,
    l.montant_ht AS montant_ht,
    r.date_jour AS date_jour,
    r.date_comptable AS date_comptable
  FROM n03 AS l
  INNER JOIN n06 AS r
    ON l.date_facture = r.date_jour
), cal_fiscal_nordis_month AS (
  SELECT
    period_name AS period_name,
    start_date AS start_date,
    end_date AS end_date,
    period_value AS period_value
  FROM (VALUES
    (
      'FY2026_M01',
      CAST('2025-10-01' AS DATE),
      CAST('2025-10-31' AS DATE),
      CAST('2025-10-01' AS DATE)
    ),
    (
      'FY2026_M02',
      CAST('2025-11-01' AS DATE),
      CAST('2025-11-30' AS DATE),
      CAST('2025-11-01' AS DATE)
    ),
    (
      'FY2026_M03',
      CAST('2025-12-01' AS DATE),
      CAST('2025-12-31' AS DATE),
      CAST('2025-12-01' AS DATE)
    ),
    (
      'FY2026_M04',
      CAST('2026-01-01' AS DATE),
      CAST('2026-01-31' AS DATE),
      CAST('2026-01-01' AS DATE)
    ),
    (
      'FY2026_M05',
      CAST('2026-02-01' AS DATE),
      CAST('2026-02-28' AS DATE),
      CAST('2026-02-01' AS DATE)
    ),
    (
      'FY2026_M06',
      CAST('2026-03-01' AS DATE),
      CAST('2026-03-31' AS DATE),
      CAST('2026-03-01' AS DATE)
    ),
    (
      'FY2026_M07',
      CAST('2026-04-01' AS DATE),
      CAST('2026-04-30' AS DATE),
      CAST('2026-04-01' AS DATE)
    ),
    (
      'FY2026_M08',
      CAST('2026-05-01' AS DATE),
      CAST('2026-05-31' AS DATE),
      CAST('2026-05-01' AS DATE)
    ),
    (
      'FY2026_M09',
      CAST('2026-06-01' AS DATE),
      CAST('2026-06-30' AS DATE),
      CAST('2026-06-01' AS DATE)
    ),
    (
      'FY2026_M10',
      CAST('2026-07-01' AS DATE),
      CAST('2026-07-31' AS DATE),
      CAST('2026-07-01' AS DATE)
    ),
    (
      'FY2026_M11',
      CAST('2026-08-01' AS DATE),
      CAST('2026-08-31' AS DATE),
      CAST('2026-08-01' AS DATE)
    ),
    (
      'FY2026_M12',
      CAST('2026-09-01' AS DATE),
      CAST('2026-09-30' AS DATE),
      CAST('2026-09-01' AS DATE)
    )) AS c(period_name, start_date, end_date, period_value)
), n04 AS (
  SELECT
    i.facture_id AS facture_id,
    i.commande_id AS commande_id,
    i.entite AS entite,
    i.statut AS statut,
    i.date_facture AS date_facture,
    i.montant_ttc AS montant_ttc,
    i.montant_taxes AS montant_taxes,
    i.avoirs AS avoirs,
    i.montant_ht AS montant_ht,
    i.date_jour AS date_jour,
    i.date_comptable AS date_comptable,
    c.period_value AS mois_fiscal
  FROM n07 AS i
  LEFT JOIN cal_fiscal_nordis_month AS c
    ON i.date_comptable BETWEEN c.start_date AND c.end_date
), n05 AS (
  SELECT
    mois_fiscal AS mois_fiscal,
    entite AS entite,
    SUM(montant_ht) AS revenu_net
  FROM n04
  GROUP BY
    mois_fiscal,
    entite
), chk_n07_right AS (
  SELECT
    COUNT_BIG(*) AS problems
  FROM (
    SELECT
      date_jour AS date_jour
    FROM n06
    WHERE
      NOT date_jour IS NULL
    GROUP BY
      date_jour
    HAVING
      COUNT_BIG(*) > 1
  ) AS d
), chk_n04_calendar AS (
  SELECT
    COUNT_BIG(*) AS problems
  FROM n07 AS i
  WHERE
    NOT i.date_comptable IS NULL
    AND NOT EXISTS(
      SELECT
        1
      FROM cal_fiscal_nordis_month AS c
      WHERE
        i.date_comptable BETWEEN c.start_date AND c.end_date
    )
), atlas_guard AS (
  SELECT
    CASE
      WHEN chk_n07_right.problems > 0
      THEN CAST('atlas: cardinalité N:1 non respectée en n07, clés en double à droite : ' + CAST(chk_n07_right.problems AS VARCHAR(MAX)) AS INT)
      WHEN chk_n04_calendar.problems > 0
      THEN CAST('atlas: dates hors du calendrier fiscal_nordis 2026.1 en n04 : ' + CAST(chk_n04_calendar.problems AS VARCHAR(MAX)) AS INT)
    END AS failure
  FROM chk_n07_right
  CROSS JOIN chk_n04_calendar
)
SELECT
  mois_fiscal,
  entite,
  revenu_net
FROM n05
WHERE
  (
    SELECT
      failure
    FROM atlas_guard
  ) IS NULL
UNION ALL
SELECT
  NULL AS mois_fiscal,
  NULL AS entite,
  NULL AS revenu_net
FROM atlas_guard
WHERE
  NOT atlas_guard.failure IS NULL
