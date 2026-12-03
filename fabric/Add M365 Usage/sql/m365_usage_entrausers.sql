-- Current licence snapshot, not historical entitlement or a fabricated SKU assignment.
SELECT
    LOWER(TRIM(o.PersonId_Normalized)) AS userPrincipalName,
    o.displayName,
    o.PersonId AS mail,
    o.JobTitle AS jobTitle,
    o.Organization AS department,
    o.companyName,
    o.officeLocation,
    o.city,
    o.country,
    o.accountEnabled,
    o.usageLocation,
    o.state,
    o.employeeType,
    o.employeeHireDate,
    o.userType,
    o.costCenter AS employeeOrgData_costCenter,
    o.division AS employeeOrgData_division,
    LOWER(TRIM(o.managerUPN)) AS manager_userPrincipalName,
    CAST(NULL AS VARCHAR(100)) AS assignedLicenses,
    CASE WHEN l.licensed = 1 THEN 'True' ELSE 'False' END AS hasLicense
FROM dbo.copilot_org_data o
LEFT JOIN (
    SELECT LOWER(TRIM(UPN_Normalized)) AS upn,
        MAX(CASE WHEN UPPER(TRIM(COALESCE(Has_license, ''))) IN ('TRUE', '1') THEN 1 ELSE 0 END) AS licensed
    FROM dbo.copilot_licensed_users GROUP BY LOWER(TRIM(UPN_Normalized))
) l ON l.upn = LOWER(TRIM(o.PersonId_Normalized))
WHERE TRIM(COALESCE(o.PersonId_Normalized, '')) <> ''