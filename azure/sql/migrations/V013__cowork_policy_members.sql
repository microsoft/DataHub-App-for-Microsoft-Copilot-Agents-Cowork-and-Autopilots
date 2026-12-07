-- Copilot Cost Management preview: spending policies, the Cowork population and per-user weekly credits.
IF OBJECT_ID(N'dbo.copilot_cost_policy', N'U') IS NULL
CREATE TABLE dbo.copilot_cost_policy (
    [spending_policy_id] NVARCHAR(4000) NULL,
    [name] NVARCHAR(4000) NULL,
    [plan_limit] FLOAT NULL,
    [user_limit] FLOAT NULL,
    [included_services] NVARCHAR(4000) NULL,
    [audience_type] NVARCHAR(4000) NULL,
    [status] NVARCHAR(4000) NULL,
    [billing_methods] NVARCHAR(4000) NULL,
    [cowork_enabled] BIT NULL,
    [workiq_enabled] BIT NULL,
    [member_count] BIGINT NULL,
    [snapshot_at] DATETIME2(6) NULL,
    [_loaded_at] DATETIME2(6) NULL
);
GO

IF OBJECT_ID(N'dbo.cowork_policy_members', N'U') IS NULL
CREATE TABLE dbo.cowork_policy_members (
    [user_id] NVARCHAR(4000) NULL,
    [user_principal_name] NVARCHAR(4000) NULL,
    [spending_policy_id] NVARCHAR(4000) NULL,
    [group_id] NVARCHAR(4000) NULL,
    [source] NVARCHAR(4000) NULL,
    [is_primary] BIT NULL,
    [first_seen_date] DATE NULL,
    [last_seen_date] DATE NULL,
    [is_current] BIT NULL,
    [_loaded_at] DATETIME2(6) NULL
);
GO

IF OBJECT_ID(N'dbo.cowork_credits_api_weekly', N'U') IS NULL
CREATE TABLE dbo.cowork_credits_api_weekly (
    [person_id] NVARCHAR(4000) NULL,
    [user_principal_name] NVARCHAR(4000) NULL,
    [entra_id] NVARCHAR(4000) NULL,
    [people_historical_id] NVARCHAR(4000) NULL,
    [service_id] NVARCHAR(4000) NULL,
    [service_name] NVARCHAR(4000) NULL,
    [spending_policy_id] NVARCHAR(4000) NULL,
    [metric_date] DATE NULL,
    [session_count] INT NULL,
    [spending_policy_limit] BIGINT NULL,
    [credits_used] FLOAT NULL,
    [user_limit] BIGINT NULL,
    [is_estimate] BIT NULL,
    [days_covered] INT NULL,
    [_loaded_at] DATETIME2(6) NULL
);
GO

IF NOT EXISTS (SELECT 1 FROM dbo.schema_version WHERE version = 13)
INSERT dbo.schema_version (version, description) VALUES (13, N'Cowork population and credits from Copilot Cost Management');
GO
