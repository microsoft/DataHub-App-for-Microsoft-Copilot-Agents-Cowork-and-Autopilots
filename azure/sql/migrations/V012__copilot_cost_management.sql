-- Copilot Cost Management preview: separate service, funding and balance grains.
IF OBJECT_ID(N'dbo.copilot_cost_service_daily', N'U') IS NULL
CREATE TABLE dbo.copilot_cost_service_daily (
    [usage_date] DATE NULL,
    [service_id] NVARCHAR(4000) NULL,
    [consumed_quantity] FLOAT NULL,
    [unit] NVARCHAR(4000) NULL
);
GO

IF OBJECT_ID(N'dbo.copilot_cost_funding_monthly', N'U') IS NULL
CREATE TABLE dbo.copilot_cost_funding_monthly (
    [usage_month] DATE NULL,
    [funding_class] NVARCHAR(4000) NULL,
    [consumed_quantity] FLOAT NULL,
    [unit] NVARCHAR(4000) NULL,
    [latest_source_datetime] NVARCHAR(4000) NULL
);
GO

IF OBJECT_ID(N'dbo.copilot_cost_balance', N'U') IS NULL
CREATE TABLE dbo.copilot_cost_balance (
    [snapshot_at] DATETIME2(6) NULL,
    [billing_method] NVARCHAR(4000) NULL,
    [purchased_quantity] FLOAT NULL,
    [consumed_quantity] FLOAT NULL,
    [remaining_quantity] FLOAT NULL,
    [unit] NVARCHAR(4000) NULL,
    [last_modified_datetime] NVARCHAR(4000) NULL
);
GO

IF NOT EXISTS (SELECT 1 FROM dbo.schema_version WHERE version = 12)
INSERT dbo.schema_version (version, description) VALUES (12, N'Copilot Cost Management preview');
GO
