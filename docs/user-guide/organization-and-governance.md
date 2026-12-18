# Organization administration and governance

> Chinese: [Chinese](../zh-CN/user-guide/organization-and-governance.md)

## Who can do this

Organization Admins (`admin`) manage their home Organization. Platform Admins (`platform-admin`) can explicitly enter another Organization while keeping their own account and home Organization. Changing member details or the operating Organization's name requires `users:manage`; using Audit center and Feedback management requires `admin:access`. Each business console also checks its own permissions and resource scope. Active, signed-in users, including guests, can send product feedback and view their own feedback.

The other roles are guest, hardware user, software user, hardware committer, and software committer. See [Account and access](account-and-access.md) for registration, password tasks, and access requests. Admin consoles are not the entry point for requesting access.

An Organization is an independent collaboration and data space. Use Teams for hardware/software groups within that space. Every account belongs to one home Organization. The operating Organization shown on the page controls business requests; choosing an identifier alone grants no access. Project participation, review duties and human approval for Agent/device writes remain independent.

## Create and enter an Organization

Platform administrators open **Organization management** to reach the directory (`/platform/organizations`). Search by name or identifier, or select **Create organization** and provide the initial administrator's identity. On a local deployment, supply a username and initial password; an OIDC deployment requires an explicit provider subject. Confirm creation, then check the resulting Organization and administrator before sharing their sign-in details.

Select **View**, then **Enter organization**. The workspace provides Overview, Members and permissions, Teams, Project permissions, Resources and Settings. Check **Current operating organization** before changing data. Each tab keeps its own target; **Organization directory** returns to the directory and **Return to home organization** ends the selected scope. Your profile, password and sessions continue to belong to your real account.

Use **Resources** to open the existing parameter, knowledge, log, device-pairing and integration-credential consoles in the displayed scope. Resource links do not grant additional access. Ordinary members continue to use their home Organization without a scope selector.

## Maintain your Organization and members

1. Open Organization management (`/organization`). Check the Organization identifier and display name. To rename it, edit the display name and select Save name. Renaming does not change the Organization's identity or your membership.
2. Open People management (`/organization/members`) and the Account library tab. Search or filter the directory to find the member; check their role and enabled/disabled status before changing anything. Old `/user-permissions` bookmarks resolve to this people-management area.
3. To create a local account, select Add user, enter the name, username, title, initial password and confirmation, and choose the appropriate role. Follow the form's validation and wait for a successful result before handing over the account.
4. Open member details to edit organization roles. Select any combination, or clear all roles for an ordinary member, then save and review the confirmation. Project review duties remain independent. If another administrator has changed the roles, the dialog shows the current set; choose **Reload current roles**, review it, and select your changes again before saving. Closing or switching to project duties prompts before discarding unsaved role changes.
5. To change a member's enabled status, use the row menu and review the confirmation. Disabling an account prevents sign-in. Enabling it restores access under its assigned roles without granting extra permissions.

An Organization Admin cannot grant or revoke the Platform Admin role or manage a Platform Admin account through the protected row controls. Only a Platform Admin can perform those privileged operations. You cannot disable or delete your own signed-in account, or remove your own final Admin capability.

If you only need to stop access, disable the account. This immediately revokes personal sessions, credentials and device pairings; handover can follow. Delete user permanently removes the account and personal access, while unfinished business, drafts and historical authorship stay in the original Organization for handover. Organization machine credentials remain independent of their creator. Permanent Organization erasure is a separate operation that also removes that Organization's business history. For password resets, use [Reset a member's local password](account-and-access.md#reset-a-members-local-password).

## Create users from an Excel template

In the local-account deployment, open **Bulk import** in Members and permissions. Check the displayed target Organization, download the `.xlsx` template, and fill its data sheet with one user per row. Each batch belongs to that Organization and supports 1–500 users. Organization administrators manage their own Organization; platform administrators may explicitly select another active Organization.

The five columns are name, username, initial password, title and Organization roles. Only title is optional. Keep every value as text, including passwords with leading zeroes or spaces. Use the exact Chinese headings and role names from the template, with a full-width semicolon between roles:

```text
Data sheet: 用户数据
Headings: 姓名 | 用户名 | 初始密码 | 职务 | 组织角色
Multiple roles: 硬件开发；软件开发
```

The instructions and example sheets are references and are not imported. The file limit is 2 MiB; formulas, merged input cells and nontext values are rejected. Hidden or filtered rows are still included.

Upload the completed file and review the target Organization, user count, roles and any privileged accounts. The preview never shows passwords. Correct every reported issue in the original workbook, using the original Excel row numbers, then upload it again. Existing usernames are conflicts even when they belong to another Organization; import never changes an existing account. Any error prevents the entire batch from being created.

After a clean preview, select **Confirm creation** once. Successful accounts are enabled immediately with their supplied passwords and Organization roles. Team membership and project permissions are configured separately. Deliver initial credentials through your trusted channel; users may change their passwords from their profiles, without a forced first-login reset.

Download the password-free error or result list when needed. It is a report, not a replacement import template. If the connection is lost or the page is refreshed after submission, recover the original batch result before starting another import. An unknown result does not mean the batch failed. The page retains only a batch locator for recovery and may ask you to reselect the original workbook. Closing after submission does not cancel a request already being processed. No import-history page is provided.

## Invite a collaborator

In Members and permissions, open **Manage invitations**, then **Create invitation**. Choose the Organization roles, preset Teams, projects and each project's editing roles. Generate and copy the one-time link; the recipient checks the offer and sets their own local username and password. The accepted account receives the valid presets together. See [Accept an invitation](account-and-access.md#accept-an-invitation) for the recipient steps.

Check pending, accepted, revoked and expired states in the invitation list. Regenerating a link invalidates its previous version. If a preset or the inviter's authority is no longer valid, acceptance stops without creating a partial account: correct the offer and regenerate it. An invitation never moves an existing account between Organizations or lets an Organization administrator grant Platform Admin.

![Organization member management with seeded accounts](images/organization-and-governance-members.png)

*Seeded member management as an Organization Admin; no role or account is changed.*

## Configure project permissions

In **Manage invitations**, choose Organization roles, Teams and projects. The recipient can edit all parameters, including critical ones, in the selected projects after acceptance. This also applies to pending invitations with legacy project editing roles. Assign review and merge separately after joining. The preview lists all presets. If any preset becomes invalid or the sender loses authority, acceptance creates no account. Correct the presets and regenerate the invitation to invalidate the old link.

Open **Project permissions** (`/organization/projects`), select a project and choose **Add participant** or **Configure permissions**. Member details opens the same dialog. Verify the current Organization, project, member and job title. Each tab keeps its own operating Organization. Set the three choices independently.

| Setting | Choices | Effect |
| --- | --- | --- |
| Parameter editing | None / All parameters | All parameters includes critical parameters in this project. |
| Hardware review | No / Yes | Yes makes the member eligible for hardware review. |
| Software permissions | None / Merge only / Review and merge | Only the last option qualifies an active member for software review. Both grant merge eligibility. |

Review the changes and save. Setting all three to None or No removes these explicit permissions. Changing one setting preserves the other two. A disabled account can only lose privileges. An intervening change requires a fresh check. If a draft reports a missing software reviewer, select **Review and merge** for an active member and verify the review pool.

Under **Bulk grant project permissions**, select a Team and individual members, then compare current and proposed permissions. Grants are additive. None preserves existing rights and Merge only preserves an existing reviewer. Disabled or unavailable members are skipped. Each member is saved independently. Check individual results and recheck unfinished items before retrying. Later Team changes do not affect these grants.

Upgrade promotes every existing project editor to all parameters in that project and preserves review and merge assignments. Organization job titles, including MDE, confer no project review duty. Organization and platform administrators retain their existing administrative access. Project permissions grant no independent device access. Changes still follow the existing review process.

## Group members into teams

Open **Teams** (`/organization/teams`) in the current Organization workspace. Administrators can create, rename and delete flat teams. Choose **Manage members** to select several members, select all, or clear the selection, then save. A member may belong to several teams; disabled members remain identifiable in the selector. The team list shows its members, and the member directory and member details show team membership.

Teams only group people. Membership changes grant no project permissions. Deleting a team removes its grouping relationships while retaining member accounts, projects and individually configured roles. Platform administrators can use the same page after explicitly entering the target Organization; the operation remains attributed to their real account.

## Decide a Committer registration request

In People management (`/organization/members`), switch to Registration requests. Check the applicant's Organization, account identifier, current role and requested hardware/software committer role, then choose one of three outcomes.

- Approval assigns the requested Committer role and activates the account. The applicant can then sign in with the original credentials.
- Enable as ordinary member rejects the promotion, confirms the corresponding hardware/software User role, and activates the account. The applicant can sign in with the original credentials, without the requested Committer role.
- Reject and keep disabled closes the request without activating the account or granting the requested role.
- Organization Admins review their own Organization's requests. Platform Admins' queue can include other Organizations; check the Organization shown before deciding.

The request closes atomically with account changes, audit and notifications. If an administrator has since adjusted the account's activation or Organization roles, approval/enabling refuses to overwrite those settings. Close the obsolete request to preserve the current settings, then manage the member directly. Profile changes and project duties do not invalidate a request. A failed action keeps its confirmation available for retry.

Processing history and notifications record the roles and ability to sign in at the time of the decision. Later account changes do not rewrite that history. Older rejected requests without a recorded account outcome are labeled as unknown; their outcome is not inferred from today's account status. This queue handles self-registration requests; change existing members' roles in Account library.

## Find who changed what, when and why

Open Audit center (`/audit`) to search parameter, log, debugging, Agent and user-governance events within the displayed operating Organization. A platform administrator's cross-Organization action retains that administrator as its actor.

1. Search for the operation, actor or event type. Narrow by business module, project, time window and severity; the project filter is available when projects are listed.
2. Select an event. Check the actor, occurrence time, operation and target. Review the change summary, before/after values and reason when available; some events do not include these details.
3. Expand technical details if you need object identifiers or the trace identifier. When a trace is present, inspect related events or filter to that trace to check the records for the same operation.
4. Use Load more for additional matches. Export CSV exports matching records in API mode, capped at 2,000 rows; narrow the filters for larger investigations. The CSV contains event identifiers and summary fields, not every detail or reason shown in the event dialog.

If no record appears, check the filters, loading errors and available history before deciding whether an action occurred. For retention policy, see [Audit retention](../security/audit-retention.md).

![Organization audit center search and filters](images/organization-and-governance-audit.png)

*Audit search and filters; no business actions were performed to populate the history for this screenshot.*

## Choose the right console and maintain modules

Organization management and Organization-scoped parameter governance have different entry points. To maintain an asset, start in its business console, then use Audit center (`/audit`) to check the changes recorded across consoles.

| Task | Navigation label and route | What belongs here |
| --- | --- | --- |
| Maintain parameter assets | Parameter admin (`/parameter-admin`); Parameter definition management (`/parameter-admin/specs`); Module management (`/parameter-admin/modules`); Project operations (`/parameter-admin/projects`) | Govern definitions, organize the parameter module tree, and manage projects. See [Parameter management](parameter-management.md) for imports and project workflows. |
| Maintain debugging assets | Debugging admin (`/debugging-admin`); Node debugging area (`/debugging-admin/nodes`) | The default area maintains reload configuration; the node area maintains logical nodes, protocol bindings and the debugging module tree. See [Device debugging](device-debugging.md). |
| Govern log analysis | Log admin (`/log-admin`) | Inspect analysis records and quality, and maintain business domains. Domain governance requires `logs:admin-domains`. See [Log analysis](log-analysis.md). |
| Govern knowledge | Knowledge admin (`/knowledge-admin`) | Review Agent drafts, manage archived entries and inspect index health. Management operations require the knowledge-management capability. See [Knowledge](knowledge.md). |

For parameter modules, open Module management (`/parameter-admin/modules`), expand the tree and check the parent before adding a root or child module. Use the available edit, rename and move controls to adjust the hierarchy. Inspect registered Catalog subjects through their placement controls; changing a classification does not create a new definition. A business module with children cannot be deleted. Deleting an eligible leaf can leave retained Subject placements unset; review their placement afterward. Read driver-group dissolution warnings separately; do not treat this as deleting an empty category.

For debugging modules, open Debugging admin's Node debugging area (`/debugging-admin/nodes`) and Module management. Add roots or children, rename, or move modules to an allowed parent. Delete only modules without children or node references. The parameter and debugging trees are maintained separately: changing one does not reorganize the other.

## Suspend and restore an Organization

Platform administrators can open an Organization's details in **Organization directory** and confirm **Suspend organization** or **Restore organization**. Suspension preserves member read access and business history. New changes, invitations and public registrations, machine integration calls, queued task claims, outgoing callbacks and device operations pause. Personal profiles, password/session management and sign-out remain available. The Organization workspace shows its suspended state; platform administrators can still restore administration and assign handovers.

Analysis and indexing already in progress can save their results. Device operations already dispatched retain their actual outcome; suspension does not claim to undo them. Restoring an Organization rechecks queued work against current data and configuration. It keeps individually disabled members and revoked credentials disabled, and previous device approvals or reload deployment intents must be requested again.

## Continue business work after departure

Open **Business handover** from Organization → Members (`/organization/handovers`) to continue Knowledge drafts, unfinished import batches, feedback drafts and open feedback responsibilities after a member leaves. These remain in their original Organization after disabling, deleting or transferring a member. The default list shows work with no currently eligible responsible person; clear the filter to inspect all unfinished work.

The same page lists project parameter/value and node drafts, unsubmitted source candidates, initialization drafts, and outstanding hardware review, software review and merge duties. Assign work to a currently qualified member, explicitly leave it pending, or claim a draft as the real administrator and continue it. Existing competing drafts are never overwritten. Project participation and review duties remain separate: handover grants neither. Initialization continues in its retained draft; parameter and source editing resume in their existing workbenches. Original authors, Agent provenance and completed review signatures remain unchanged; assignment checks the latest work version and rolls back if its audit cannot commit.

Administrators can continue pending work immediately or assign a successor: an active Organization knowledge editor for knowledge, an active member for feedback drafts, and an active administrator for submitted feedback triage. Leaving work unassigned keeps it pending and available to administrators. Assignment never submits a draft or changes original creators and historical signatures. Analysis-skill drafts remain editable in skill administration. Organization machine credentials remain independent; personal passwords, sessions, private Agent conversations and pairings never transfer.

## Transfer an account

A platform administrator opens the member's row menu and chooses **Transfer to another organization**. Select the target and its explicit roles, then **Preview impact**. Check source responsibilities, drafts, identity conflicts and credential revocation before confirming. Normal changes must leave an active Organization administrator; emergency administrator recovery is a separate platform action.

Transfer keeps the account identifier and local username, clears the source Organization's roles, Team membership and project grants, and revokes old personal sessions and pairings. Source work and historical signatures stay in the source Organization. Assign successors there; the destination's roles do not grant access back to that work. Local users sign in again. OIDC users remain marked **Waiting for identity-system synchronization** until a fresh login has the target Organization claim and the correct explicit binding. The member details show the target and **Refresh synchronization result**; a failed check remains retryable. See [After an account transfer](account-and-access.md#after-an-account-transfer).

## Permanently erase an Organization

Only a platform administrator can start erasure. Move any accounts that must survive into another Organization first, including platform accounts whose home would otherwise be deleted. In the directory, open the Organization's details and **Deletion impact**, inspect the actual affected data and shared-retention notices, then **Start permanent deletion**. Enter the displayed Organization identifier to confirm this irreversible operation.

Accepted erasure stops new use and new producers immediately. **Cleanup records** remains available independently of the Organization and its members. It shows each domain's progress and failures; after a process or storage fault, reopen that record and choose **Continue cleanup**. Completed domains remain complete. A failure is not a completed deletion, and restarting or recreating the Organization is not a retry procedure. Only the final **Deleted** result confirms convergence; the final receipt retains the approved minimal actor, target, time, counts and result rather than business content.

Other Organizations' data, shared Catalog history and references still needed elsewhere remain protected. Erasure cannot recall a callback already sent or promise immediate removal from retained backups. Before restoring an older backup, operations must preserve the latest deletion state and replay it against the isolated restored stores before reopening traffic or workers. Follow [Backup and restore](../runbooks/backup-restore.md#organization-deletion-replay); do not re-enable restored accounts or edit deletion rows as a shortcut.

## Send product feedback with screenshots

Problem feedback opens a dialog on the current route. Open it from Problem feedback in the navigation or, where available, the page footer. Start from the affected page so the feedback records the correct page title and path; revisit the conversation in My feedback (`/feedback`).

1. Choose Experience issue, Data issue, Export/submission failure, or Feature suggestion. Describe what you did, what you expected and what happened; a nonblank description is required.
2. Paste optional screenshots from the clipboard into the form. Preview them and remove irrelevant images before submission. Each initial submission or later reply accepts PNG, JPEG and WebP: up to five images, 5 MiB per image and 15 MiB for that message. Existing images do not consume a later reply's allowance; the form shows the current message's count and size. Remove secrets and unrelated personal information before pasting.
3. Submit feedback and wait for confirmation. Save draft keeps an unfinished report for later submission. If you close the dialog with unsent edits, the app asks whether to discard them.
4. Open My feedback in the same dialog to revisit drafts or check submitted records, attachments, status and public progress. Internal admin notes are not part of the submitter's view.

New screenshots appear with the submission or reply that added them. Historical screenshots without verifiable attribution remain in a separate section rather than being assigned to a guessed message. Failed uploads do not publish a partial reply. If storage cleanup also fails, My feedback shows the pending upload objects and **Retry upload cleanup**; this only cleans failed uploads, preserving submitted screenshots. Deployment storage capacity or object-size errors are reported separately from the current message's allowance.

Use **Delete** beside a submitted screenshot to remove an image you own; feedback administrators can also remove screenshots in their organization. The confirmation names the target. Its original message keeps a deletion marker, other messages and images remain, and old download links stop authorizing access. Shared files remain available to their other references. If physical cleanup is pending, the marker says so and offers **Retry file cleanup**; refreshing preserves this state. Historical screenshots keep unknown attribution; the proven original feedback owner or an administrator may remove them. These attachment controls also remain available on closed feedback.

Admins use Feedback management (`/feedback-admin`) to search or filter reports, inspect descriptions and screenshots, and record progress. They can start handling a report, mark it resolved after entering a resolution and public explanation, or confirm closure. Resolved or closed conversations can be reopened with a reason. Distinguish public progress from internal notes when recording an update. Product feedback and ratings of log-analysis results use separate workflows.

Open a record and choose **Edit** under **Handling arrangements** to correct its processing category, including on closed feedback. The list and category totals use the processing category and default to the submitted category until a correction is saved. The detail keeps the submitted category, original text, and submission time. The Audit center records the previous and new processing categories with the administrator's identity.
