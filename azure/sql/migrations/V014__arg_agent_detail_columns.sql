-- V014: more Azure Resource Graph agent detail (module `resourceGraph`): agent id, schema name, created
-- date, flow and connector-operation counts, GitHub Copilot and CLI flags, knowledge by type, connector
-- operations, MCP connectors and region. The Agent Monitor add-on reads them. LastUsedAt is created
-- but left blank. The publish step also adds missing columns, so this is idempotent: each column is
-- added only when it isn't there yet. Types follow resource_graph.ARG_SCHEMAS (tests/test_resource_graph.py).

IF COL_LENGTH(N'dbo.arg_agent_detail', N'AgentId') IS NULL
    ALTER TABLE dbo.arg_agent_detail ADD [AgentId] NVARCHAR(4000) NULL;
GO
IF COL_LENGTH(N'dbo.arg_agent_detail', N'SchemaName') IS NULL
    ALTER TABLE dbo.arg_agent_detail ADD [SchemaName] NVARCHAR(4000) NULL;
GO
IF COL_LENGTH(N'dbo.arg_agent_detail', N'CreatedAt') IS NULL
    ALTER TABLE dbo.arg_agent_detail ADD [CreatedAt] NVARCHAR(4000) NULL;
GO
IF COL_LENGTH(N'dbo.arg_agent_detail', N'LastUsedAt') IS NULL
    ALTER TABLE dbo.arg_agent_detail ADD [LastUsedAt] NVARCHAR(4000) NULL;
GO
IF COL_LENGTH(N'dbo.arg_agent_detail', N'ConnectorOpsCount') IS NULL
    ALTER TABLE dbo.arg_agent_detail ADD [ConnectorOpsCount] BIGINT NULL;
GO
IF COL_LENGTH(N'dbo.arg_agent_detail', N'FlowCount') IS NULL
    ALTER TABLE dbo.arg_agent_detail ADD [FlowCount] BIGINT NULL;
GO
IF COL_LENGTH(N'dbo.arg_agent_detail', N'IsGithubCopilotAgent') IS NULL
    ALTER TABLE dbo.arg_agent_detail ADD [IsGithubCopilotAgent] BIT NULL;
GO
IF COL_LENGTH(N'dbo.arg_agent_detail', N'IsCLIAgent') IS NULL
    ALTER TABLE dbo.arg_agent_detail ADD [IsCLIAgent] BIT NULL;
GO
IF COL_LENGTH(N'dbo.arg_agent_detail', N'KnowledgeByType') IS NULL
    ALTER TABLE dbo.arg_agent_detail ADD [KnowledgeByType] NVARCHAR(4000) NULL;
GO
IF COL_LENGTH(N'dbo.arg_agent_detail', N'ConnectorOperations') IS NULL
    ALTER TABLE dbo.arg_agent_detail ADD [ConnectorOperations] NVARCHAR(4000) NULL;
GO
IF COL_LENGTH(N'dbo.arg_agent_detail', N'McpConnectors') IS NULL
    ALTER TABLE dbo.arg_agent_detail ADD [McpConnectors] NVARCHAR(4000) NULL;
GO
IF COL_LENGTH(N'dbo.arg_agent_detail', N'Region') IS NULL
    ALTER TABLE dbo.arg_agent_detail ADD [Region] NVARCHAR(4000) NULL;
GO

IF NOT EXISTS (SELECT 1 FROM dbo.schema_version WHERE version = 14)
INSERT dbo.schema_version (version, description) VALUES (14, N'resourceGraph: more agent detail columns');
GO
