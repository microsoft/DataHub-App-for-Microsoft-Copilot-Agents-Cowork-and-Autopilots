-- V016: Agent job types and units of work, as the Fabric DataHub_Agent_Output_Builder notebook writes them.
-- `agent_job_types` holds one row per agent and job type (Answer, Self-service, Hand-over, Assist, Process,
-- Insight, or Unclassified), with Is_Primary on the agent's main job; `agent_output_day` the units of work
-- per day, agent, job type and source (Audit, Transcripts, Autonomous). The process step builds both from
-- the curated interactions, the autonomous runs in the parsed audit rows and the Agent Evaluator
-- transcripts (valuelens_jobs.agent_jobs); publish replaces the job types and rewrites the output day by
-- day. Created up front so a model refresh before the first build finds empty tables. Types follow
-- publish.TYPE_MAP and agent_jobs.JOB_COLUMNS / OUTPUT_COLUMNS (enforced by tests/test_azure_agent_jobs.py).

IF OBJECT_ID(N'dbo.agent_job_types', N'U') IS NULL
CREATE TABLE dbo.agent_job_types (
    [Agent_Key] NVARCHAR(4000) NULL,
    [Agent_Name] NVARCHAR(4000) NULL,
    [Job_Type] NVARCHAR(4000) NULL,
    [Job_Group] NVARCHAR(4000) NULL,
    [Unit] NVARCHAR(4000) NULL,
    [Job_Basis] NVARCHAR(4000) NULL,
    [Is_Primary] BIT NULL,
    [Evidence] FLOAT NULL,
    [Source] NVARCHAR(4000) NULL
);
GO

IF OBJECT_ID(N'dbo.agent_output_day', N'U') IS NULL
CREATE TABLE dbo.agent_output_day (
    [Date] DATE NULL,
    [Agent_Key] NVARCHAR(4000) NULL,
    [Job_Type] NVARCHAR(4000) NULL,
    [Unit] NVARCHAR(4000) NULL,
    [Source] NVARCHAR(4000) NULL,
    [Units] FLOAT NULL,
    [Evaluated_Units] FLOAT NULL,
    [Good_Units] FLOAT NULL
);
GO

IF NOT EXISTS (SELECT 1 FROM dbo.schema_version WHERE version = 16)
INSERT dbo.schema_version (version, description) VALUES (16, N'agent jobs: agent job types and units of work');
GO
