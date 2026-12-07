-- @interactions,
s AS (
    SELECT MIN(UserId) AS UserId, CreationDate, AppHost,
        COUNT(DISTINCT CASE WHEN ThreadId <> '' AND PromptCount > 0 THEN ThreadId END) AS SessionCount,
        SUM(PromptCount) AS PromptCount,
        SUM(CASE WHEN ag = 1 THEN PromptCount ELSE 0 END) AS AgentPromptCount,
        SUM(ResponseCount) AS ResponseCount,
        COUNT(DISTINCT CASE WHEN ThreadId <> '' AND PromptCount > 0 AND ag = 1 THEN ThreadId END) AS AgentSessionCount
    FROM ix
    WHERE Operation = 'CopilotInteraction'
    GROUP BY LOWER(UserId), CreationDate, AppHost
)
SELECT UserId, CreationDate, AppHost, SessionCount, PromptCount, AgentPromptCount, ResponseCount, AgentSessionCount
FROM s
WHERE NOT (SessionCount = 0 AND PromptCount = 0)