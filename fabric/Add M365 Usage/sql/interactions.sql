WITH
cp AS (
    SELECT
        MIN(LOWER(TRIM(COALESCE(Audit_UserId, '')))) AS c_uid,
        CONCAT(MIN(CAST(InteractionDate AS VARCHAR(10))), 'T00:00:00.000Z') AS c_dk,
        CONCAT(CONVERT(VARCHAR(23), MIN(CreationDate), 126), 'Z') AS c_tm,
        MIN(COALESCE(Workload, '')) AS c_wl,
        MIN(COALESCE(AppHost, '')) AS c_host,
        MIN(COALESCE(AgentId, '')) AS c_agid,
        MIN(COALESCE(AgentName, '')) AS c_agname,
        MIN(COALESCE(Context_Type, '')) AS c_ctx,
        MIN(COALESCE(ThreadId, '')) AS c_thread,
        CAST(COUNT(DISTINCT CASE WHEN LOWER(CAST(Message_isPrompt AS VARCHAR(10))) IN ('true', '1')
                                 THEN Source_MessageKey END) AS BIGINT) AS c_pc
    FROM dbo.Copilot_Interactions_Parsed
    WHERE TRIM(COALESCE(Audit_UserId, '')) LIKE '%@%'
      AND COALESCE(Exclude_Reason, '') = ''
      AND COALESCE(Source_RecordKey, '') <> ''
    GROUP BY Source_RecordKey
),
ix AS (
    SELECT c_uid AS UserId, c_dk AS CreationDate, c_tm AS CreationTime, 'CopilotInteraction' AS Operation,
        c_wl AS Workload, c_host AS AppHost, c_agid AS AgentId, c_agname AS AgentName, c_ctx AS ContextType,
        c_thread AS ThreadId, c_pc AS PromptCount, CAST(NULL AS BIGINT) AS ResponseCount,
        CAST(1 AS BIGINT) AS EventCount,
        CASE WHEN c_agid <> '' OR LOWER(c_host) IN ('agent', 'copilotstudio', 'declarativeagent', 'customengineagent') THEN 1 ELSE 0 END AS ag
    FROM cp
    UNION ALL SELECT LOWER(TRIM(COALESCE(UserId, ''))) AS UserId, COALESCE(CreationDate, '') AS CreationDate,
        COALESCE(CreationTime, '') AS CreationTime, 'ConnectedAIAppInteraction' AS Operation, COALESCE(Workload, '') AS Workload,
        COALESCE(AppHost, '') AS AppHost, COALESCE(AgentId, '') AS AgentId, COALESCE(AgentName, '') AS AgentName,
        COALESCE(ContextType, '') AS ContextType, COALESCE(ThreadId, '') AS ThreadId,
        CAST(PromptCount AS BIGINT) AS PromptCount, CAST(ResponseCount AS BIGINT) AS ResponseCount,
        CAST(COALESCE(EventCount, 1) AS BIGINT) AS EventCount,
        CASE WHEN UPPER(COALESCE(IsAgent, '')) = 'TRUE' THEN 1 ELSE 0 END AS ag
    FROM dbo.connected_ai_app_interactions
    UNION ALL SELECT LOWER(TRIM(COALESCE(UserId, ''))) AS UserId, COALESCE(CreationDate, '') AS CreationDate,
        COALESCE(CreationTime, '') AS CreationTime, 'AIAppInteraction' AS Operation, COALESCE(Workload, '') AS Workload,
        COALESCE(AppHost, '') AS AppHost, COALESCE(AgentId, '') AS AgentId, COALESCE(AgentName, '') AS AgentName,
        COALESCE(ContextType, '') AS ContextType, COALESCE(ThreadId, '') AS ThreadId,
        CAST(PromptCount AS BIGINT) AS PromptCount, CAST(ResponseCount AS BIGINT) AS ResponseCount,
        CAST(COALESCE(EventCount, 1) AS BIGINT) AS EventCount,
        CASE WHEN UPPER(COALESCE(IsAgent, '')) = 'TRUE' THEN 1 ELSE 0 END AS ag
    FROM dbo.ai_app_interactions
),
-- Each audit record counts once, irrespective of messages or resource fan-out.
ru AS (
    SELECT LOWER(TRIM(UserId)) AS UserId, CreationDate, Operation, Workload, SourceFileExtension, AppHost,
        CAST(EventCount AS BIGINT) AS EventCount, CAST(ItemsAccessedCount AS BIGINT) AS ItemsAccessedCount,
        CreationTime, MaxCreationTime, AgentId, AgentName, ContextType, IsAgentInteraction
    FROM dbo.m365_usage_rollup
    WHERE COALESCE(Operation, '') NOT IN ('CopilotInteraction', 'AIAppInteraction', 'ConnectedAIAppInteraction')
    UNION ALL
    SELECT MIN(UserId), CreationDate, Operation, Workload, '', AppHost,
        SUM(EventCount), CAST(0 AS BIGINT),
        COALESCE(MIN(CASE WHEN CreationTime <> '' THEN CreationTime END), ''),
        COALESCE(MAX(CASE WHEN CreationTime <> '' THEN CreationTime END), ''),
        AgentId, AgentName, ContextType,
        CASE WHEN MAX(ag) = 1 THEN 'TRUE' ELSE 'FALSE' END
    FROM ix
    GROUP BY LOWER(UserId), CreationDate, Operation, Workload, AppHost, AgentId, AgentName, ContextType
)