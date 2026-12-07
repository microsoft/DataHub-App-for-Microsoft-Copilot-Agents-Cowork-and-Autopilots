-- @interactions,
r AS (
    SELECT
        LOWER(COALESCE(UserId, '')) AS uid,
        COALESCE(UserId, '') AS UserId,
        COALESCE(LEFT(CreationDate, 10), '') AS dk,
        COALESCE(Operation, '') AS op,
        COALESCE(Workload, '') AS wl,
        LOWER(COALESCE(SourceFileExtension, '')) AS ext,
        LOWER(COALESCE(AppHost, '')) AS host,
        CAST(COALESCE(EventCount, 1) AS BIGINT) AS ec
    FROM ru
),
nm AS (
    SELECT uid, MIN(UserId) AS UserId FROM r GROUP BY uid
),
a AS (
    SELECT uid, dk,
        CASE
            WHEN ext IN ('docx', 'doc', 'dotx') AND op IN (/*FILE_OPERATIONS*/) THEN 'Word'
            WHEN ext IN ('xlsx', 'xls', 'xlsm', 'csv') AND op IN (/*FILE_OPERATIONS*/) THEN 'Excel'
            WHEN ext IN ('pptx', 'ppt', 'ppsx') AND op IN (/*FILE_OPERATIONS*/) THEN 'PowerPoint'
            WHEN wl = 'Exchange' AND op IN (/*EXCHANGE_OPERATIONS*/) THEN 'Outlook'
            WHEN wl = 'MicrosoftTeams' AND op IN (/*TEAMS_OPERATIONS*/) THEN 'Teams'
            WHEN op = 'CopilotInteraction' THEN 'Copilot'
            ELSE 'M365 All Apps'
        END AS app
    FROM r
),
s AS (
    SELECT uid, app, COUNT(DISTINCT dk) AS n FROM a WHERE app <> 'M365 All Apps' GROUP BY uid, app
)
SELECT
    nm.UserId,
    s.app AS AppColumn,
    CASE WHEN s.n <= 5 THEN '1-5 active days'
         WHEN s.n <= 10 THEN '6-10 active days'
         WHEN s.n <= 20 THEN '11-20 active days'
         WHEN s.n <= 40 THEN '21-40 active days'
         WHEN s.n <= 60 THEN '41-60 active days'
         WHEN s.n <= 80 THEN '61-80 active days'
         ELSE '81+ active days' END AS SessionCohort
FROM s
JOIN nm ON nm.uid = s.uid