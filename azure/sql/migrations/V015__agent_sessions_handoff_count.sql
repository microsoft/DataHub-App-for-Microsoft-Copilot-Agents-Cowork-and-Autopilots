-- V015: Agent Evaluator (module `agentEvaluator`): agent_sessions.handoff_count, the conversation's hand-offs to
-- a person (Copilot Studio `handoff.initiate` events), counted as Fabric's Copilot_Agent_Transcript_Parser
-- notebook does. Typed like the other agent_sessions columns (V008). The publish step also adds missing columns,
-- so this is idempotent: the column is added only when it isn't there yet. Rows published before it read NULL.

IF COL_LENGTH(N'dbo.agent_sessions', N'handoff_count') IS NULL
    ALTER TABLE dbo.agent_sessions ADD [handoff_count] NVARCHAR(4000) NULL;
GO

IF NOT EXISTS (SELECT 1 FROM dbo.schema_version WHERE version = 15)
INSERT dbo.schema_version (version, description) VALUES (15, N'agentEvaluator: agent_sessions.handoff_count');
GO
