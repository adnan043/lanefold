| endpoint | fuzzed (requests) | 5xx found | notes |
| --- | --- | --- | --- |
| `GET /account/delete-preflight` (server/routes/account-preflight.ts:32) | 28 | none | 200×27 401×1 |
| `GET /billing/public-plans` (server/routes/billing.ts:146) | 28 | none | 200×28 |
| `GET /workspaces/:id/billing` (server/routes/billing.ts:153) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /workspaces/:id/billing/checkout` (server/routes/billing.ts:177) | 32 | malformed JSON, no Site Key (local) | other-tenant: 404; 403×1 404×6 413×2 422×18 500×5 |
| `GET /billing/mine` (server/routes/billing.ts:243) | 28 | none | 200×27 401×1 |
| `GET /billing/settings` (server/routes/billing.ts:268) | 28 | none | 401×1 403×27 |
| `PUT /billing/settings` (server/routes/billing.ts:274) | 4 | none | 403×1 413×2 422×1 |
| `GET /billing/plans` (server/routes/billing.ts:297) | 28 | none | 401×1 403×27 |
| `PATCH /billing/plans/:plan` (server/routes/billing.ts:303) | 10 | none | other-tenant: 422; 403×1 413×2 422×7 |
| `GET /billing/workspaces` (server/routes/billing.ts:326) | 29 | none | 200×27 401×1 403×1 |
| `GET /boards/:id/access-request` (server/routes/board-access-requests.ts:64) | 34 | none | other-tenant: 200; 200×33 401×1 |
| `POST /boards/:id/access-request` (server/routes/board-access-requests.ts:78) | 65 | none | other-tenant: 202; 200×56 202×6 403×1 413×2 |
| `GET /boards/:id/access-requests` (server/routes/board-access-requests.ts:121) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /access-requests/:id/approve` (server/routes/board-access-requests.ts:145) | 32 | malformed JSON | other-tenant: 404; 403×1 404×17 413×2 422×10 500×2 |
| `POST /access-requests/:id/decline` (server/routes/board-access-requests.ts:201) | 65 | none | other-tenant: 404; 403×1 404×62 413×2 |
| `POST /boards/:id/background/upload` (server/routes/board-background.ts:45) | 50 | malformed JSON | other-tenant: 404; 201×8 403×1 404×6 413×2 422×31 500×2 |
| `POST /boards/:id/background/:uploadId/complete` (server/routes/board-background.ts:72) | 70 | none | other-tenant: 404; 403×1 404×67 413×2 |
| `GET /boards/:id/background` (server/routes/board-background.ts:127) | 34 | none | other-tenant: 404; 401×1 404×33 |
| `GET /workspaces/:id/boards/archived` (server/routes/board-extras.ts:61) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /boards/:id/archived-cards` (server/routes/board-extras.ts:108) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /boards/:id/archived-lanes` (server/routes/board-extras.ts:134) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /lanes/:id/restore` (server/routes/board-extras.ts:163) | 65 | none | other-tenant: 404; 403×1 404×62 413×2 |
| `POST /boards/:id/duplicate` (server/routes/board-extras.ts:204) | 65 | malformed JSON | other-tenant: 404; 201×8 403×1 404×6 409×40 413×2 422×6 500×2 |
| `GET /boards/:id/members` (server/routes/board-members.ts:160) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /boards/:id/members/candidates` (server/routes/board-members.ts:227) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `PUT /boards/:id/members/:userId` (server/routes/board-members.ts:246) | 37 | malformed JSON | other-tenant: 404; 200×2 403×1 404×11 413×2 422×19 500×2 |
| `POST /boards/:id/join` (server/routes/board-members.ts:368) | 65 | none | other-tenant: 404; 200×56 403×1 404×6 413×2 |
| `PATCH /boards/:id/sharing` (server/routes/board-members.ts:403) | 28 | malformed JSON | other-tenant: 404; 200×3 403×1 404×6 413×2 422×14 500×2 |
| `GET /boards/:id/invites` (server/routes/board-members.ts:419) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /boards/:id/invites` (server/routes/board-members.ts:442) | 43 | malformed JSON | other-tenant: 404; 201×4 403×1 404×6 413×2 422×28 500×2 |
| `GET /boards/:id/invite-link` (server/routes/board-members.ts:580) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /boards/:id/invite-link` (server/routes/board-members.ts:591) | 50 | malformed JSON | other-tenant: 404; 201×18 403×2 404×12 413×4 422×10 500×4 |
| `GET /guest-boards` (server/routes/board-members.ts:628) | 28 | none | 200×27 401×1 |
| `GET /boards/:id/people` (server/routes/board-people.ts:29) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /boards/:id/share` (server/routes/board-share.ts:52) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /boards/:id/share` (server/routes/board-share.ts:66) | 65 | none | other-tenant: 404; 200×9 403×1 404×6 413×2 429×47 |
| `GET /boards/:id/stale-days` (server/routes/board-stale.ts:33) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `PUT /boards/:id/stale-days` (server/routes/board-stale.ts:46) | 28 | malformed JSON | other-tenant: 404; 200×4 403×1 404×6 413×2 422×13 500×2 |
| `GET /boards/:id/workload` (server/routes/board-workload.ts:73) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /workspaces` (server/routes/boards.ts:650) | 28 | none | 200×27 401×1 |
| `POST /workspaces` (server/routes/boards.ts:661) | 26 | malformed JSON, NUL byte | 201×6 403×1 413×2 422×14 500×3 |
| `GET /workspaces/:id/boards` (server/routes/boards.ts:682) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /workspaces/:id/boards` (server/routes/boards.ts:713) | 41 | malformed JSON | other-tenant: 404; 403×1 404×6 409×9 413×2 422×21 500×2 |
| `GET /boards/:id` (server/routes/boards.ts:770) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `PATCH /boards/:id` (server/routes/boards.ts:874) | 32 | malformed JSON, NUL byte | other-tenant: 404; 200×6 403×1 404×6 413×2 422×14 500×3 |
| `PUT /boards/:id/star` (server/routes/boards.ts:919) | 65 | malformed JSON, concurrent upsert (P2002) | other-tenant: 404; 200×47 403×1 404×6 413×2 500×9 |
| `GET /boards/:id/rev` (server/routes/boards.ts:941) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /boards/:id/changes` (server/routes/boards.ts:951) | 34 | none | other-tenant: 404; 401×1 404×6 422×27 |
| `POST /boards/:id/lanes` (server/routes/boards.ts:1008) | 32 | malformed JSON, NUL byte | other-tenant: 404; 201×6 403×1 404×6 413×2 422×14 500×3 |
| `PATCH /lanes/:id` (server/routes/boards.ts:1041) | 32 | malformed JSON, NUL byte | other-tenant: 404; 200×6 403×1 404×6 413×2 422×14 500×3 |
| `POST /lanes/:id/move` (server/routes/boards.ts:1063) | 46 | malformed JSON | other-tenant: 404; 200×19 403×2 404×12 409×1 413×4 422×4 500×4 |
| `GET /lanes/:id/cards` (server/routes/boards.ts:1108) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /lanes/:id/cards` (server/routes/boards.ts:1133) | 32 | malformed JSON, NUL byte | other-tenant: 404; 201×6 403×1 404×6 413×2 422×14 500×3 |
| `PATCH /cards/:id` (server/routes/boards.ts:1189) | 50 | malformed JSON | other-tenant: 404; 200×3 403×2 404×12 413×4 422×25 500×4 |
| `POST /cards/:id/move` (server/routes/boards.ts:1233) | 35 | malformed JSON | other-tenant: 404; 200×5 403×1 404×7 409×1 413×2 422×17 500×2 |
| `POST /cards/:id/restore` (server/routes/boards.ts:1337) | 65 | none | other-tenant: 404; 403×1 404×62 413×2 |
| `GET /boards/:id/labels` (server/routes/card-bulk.ts:229) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /cards/:id/detail` (server/routes/card-detail.ts:617) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `PATCH /cards/:id/details` (server/routes/card-detail.ts:699) | 32 | malformed JSON, NUL byte | other-tenant: 404; 200×6 403×1 404×6 413×2 422×14 500×3 |
| `PUT /cards/:id/watch` (server/routes/card-detail.ts:771) | 65 | none | other-tenant: 404; 200×56 403×1 404×6 413×2 |
| `GET /cards/:id/activity` (server/routes/card-detail.ts:785) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /cards/:id/people` (server/routes/card-detail.ts:805) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /boards/:id/labels` (server/routes/card-detail.ts:827) | 43 | malformed JSON, NUL byte | other-tenant: 404; 201×8 403×1 404×6 413×2 422×23 500×3 |
| `PATCH /labels/:id` (server/routes/card-detail.ts:849) | 32 | malformed JSON, NUL byte | other-tenant: 404; 200×7 403×1 404×6 413×2 422×13 500×3 |
| `PUT /cards/:id/labels/:labelId` (server/routes/card-detail.ts:852) | 70 | none | other-tenant: 404; 200×56 403×1 404×11 413×2 |
| `PUT /cards/:id/members/:userId` (server/routes/card-detail.ts:856) | 70 | none | other-tenant: 404; 200×56 403×1 404×11 413×2 |
| `POST /cards/:id/checklists` (server/routes/card-detail.ts:860) | 32 | malformed JSON, NUL byte, lone surrogate | other-tenant: 404; 201×5 403×1 404×6 413×2 422×14 500×4 |
| `PATCH /checklists/:id` (server/routes/card-detail.ts:878) | 32 | malformed JSON, NUL byte | other-tenant: 404; 200×6 403×1 404×6 413×2 422×14 500×3 |
| `POST /checklists/:id/items` (server/routes/card-detail.ts:917) | 32 | malformed JSON, NUL byte | other-tenant: 404; 201×6 403×1 404×6 413×2 422×14 500×3 |
| `PATCH /checklist-items/:id` (server/routes/card-detail.ts:970) | 28 | malformed JSON | other-tenant: 404; 200×3 403×1 404×6 413×2 422×14 500×2 |
| `GET /cards/:id/comments` (server/routes/card-detail.ts:1069) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /cards/:id/comments` (server/routes/card-detail.ts:1089) | 32 | malformed JSON, NUL byte | other-tenant: 404; 201×6 403×1 404×6 413×2 422×14 500×3 |
| `PATCH /comments/:id` (server/routes/card-detail.ts:1138) | 32 | malformed JSON, NUL byte | other-tenant: 404; 200×6 403×1 404×6 413×2 422×14 500×3 |
| `PUT /comments/:id/reactions` (server/routes/card-detail.ts:1190) | 32 | malformed JSON | other-tenant: 404; 200×3 403×1 404×6 413×2 422×18 500×2 |
| `POST /cards/:id/attachments/link` (server/routes/card-detail.ts:1220) | 32 | malformed JSON | other-tenant: 404; 201×3 403×1 404×6 413×2 422×18 500×2 |
| `POST /cards/:id/attachments/upload` (server/routes/card-detail.ts:1241) | 50 | malformed JSON | other-tenant: 404; 201×4 403×1 404×6 413×2 422×31 429×4 500×2 |
| `POST /attachments/:id/complete` (server/routes/card-detail.ts:1281) | 65 | none | other-tenant: 404; 403×1 404×62 413×2 |
| `GET /attachments/:id/view` (server/routes/card-detail.ts:1329) | 34 | none | other-tenant: 404; 401×1 404×33 |
| `PATCH /attachments/:id` (server/routes/card-detail.ts:1345) | 32 | malformed JSON | other-tenant: 404; 200×7 403×1 404×6 413×2 422×14 500×2 |
| `PUT /cards/:id/cover` (server/routes/card-detail.ts:1396) | 28 | malformed JSON | other-tenant: 404; 200×1 403×1 404×6 413×2 422×16 500×2 |
| `GET /boards/:id/field-values` (server/routes/card-fields.ts:134) | 34 | none | other-tenant: 404; 200×23 401×1 404×6 422×4 |
| `POST /boards/:id/fields` (server/routes/card-fields.ts:191) | 43 | malformed JSON, NUL byte | other-tenant: 404; 201×6 403×1 404×6 413×2 422×25 500×3 |
| `PUT /boards/:id/fields/order` (server/routes/card-fields.ts:219) | 30 | malformed JSON | other-tenant: 404; 403×1 404×6 409×3 413×2 422×16 500×2 |
| `PATCH /fields/:id` (server/routes/card-fields.ts:240) | 32 | malformed JSON, NUL byte, lone surrogate | other-tenant: 404; 200×5 403×1 404×6 413×2 422×14 500×4 |
| `POST /fields/:id/options` (server/routes/card-fields.ts:268) | 43 | malformed JSON, NUL byte | other-tenant: 404; 201×6 403×1 404×6 413×2 422×25 500×3 |
| `PATCH /field-options/:id` (server/routes/card-fields.ts:287) | 32 | malformed JSON, NUL byte | other-tenant: 404; 200×6 403×1 404×6 413×2 422×14 500×3 |
| `POST /cards/:id/copy` (server/routes/card-fields.ts:291) | 65 | none | other-tenant: 404; 201×56 403×1 404×6 413×2 |
| `PUT /cards/:id/fields/:fieldId` (server/routes/card-fields.ts:343) | 37 | malformed JSON, NUL byte | other-tenant: 404; 200×7 403×1 404×11 413×2 422×13 500×3 |
| `POST /cards/:id/copy-to-board` (server/routes/card-move-board.ts:209) | 35 | malformed JSON | other-tenant: 404; 403×1 404×11 413×2 422×19 500×2 |
| `GET /cards/:id/recurrence` (server/routes/card-recurrence.ts:60) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `PUT /cards/:id/recurrence` (server/routes/card-recurrence.ts:68) | 57 | malformed JSON | other-tenant: 404; 200×6 403×1 404×6 413×2 422×40 500×2 |
| `GET /workspaces/:id/card-templates` (server/routes/card-templates.ts:135) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /workspaces/:id/card-templates` (server/routes/card-templates.ts:144) | 39 | malformed JSON, NUL byte | other-tenant: 404; 201×7 403×1 404×6 413×2 422×20 500×3 |
| `POST /cards/:id/save-template` (server/routes/card-templates.ts:153) | 32 | malformed JSON, NUL byte | other-tenant: 404; 201×6 403×1 404×6 413×2 422×14 500×3 |
| `POST /cards/:id/apply-template` (server/routes/card-templates.ts:200) | 28 | malformed JSON | other-tenant: 422; 200×1 403×1 413×2 422×22 500×2 |
| `GET /conversations/:id` (server/routes/chat-extras.ts:60) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /workspaces/:id/members/search` (server/routes/chat-extras.ts:106) | 34 | none | other-tenant: 404; 200×26 401×1 404×6 422×1 |
| `GET /cards/refs` (server/routes/chat-extras.ts:129) | 28 | none | 422×28 |
| `POST /messages/:id/card` (server/routes/chat-extras.ts:152) | 28 | malformed JSON | other-tenant: 404; 201×3 403×1 404×7 413×2 422×13 500×2 |
| `POST /conversations/:id/attachments` (server/routes/chat-files.ts:71) | 50 | malformed JSON | other-tenant: 404; 403×1 404×6 413×2 422×31 429×8 500×2 |
| `POST /chat/attachments/:id/complete` (server/routes/chat-files.ts:109) | 65 | none | other-tenant: 404; 403×1 404×62 413×2 |
| `GET /chat/attachments/:id/view` (server/routes/chat-files.ts:161) | 34 | none | other-tenant: 404; 401×1 404×33 |
| `GET /chat/pulse` (server/routes/chat.ts:822) | 28 | none | 200×27 401×1 |
| `GET /workspaces/:id/conversations` (server/routes/chat.ts:838) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /workspaces/:id/conversations` (server/routes/chat.ts:889) | 43 | malformed JSON | other-tenant: 404; 201×7 403×1 404×6 413×2 422×25 500×2 |
| `GET /boards/:id/conversation` (server/routes/chat.ts:1015) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /boards/:id/conversation` (server/routes/chat.ts:1030) | 65 | none | other-tenant: 404; 200×56 403×1 404×6 413×2 |
| `GET /conversations/:id/messages` (server/routes/chat.ts:1055) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /conversations/:id/messages` (server/routes/chat.ts:1096) | 43 | malformed JSON | other-tenant: 404; 200×6 201×1 403×1 404×6 413×2 422×25 500×2 |
| `POST /conversations/:id/read` (server/routes/chat.ts:1252) | 28 | malformed JSON | other-tenant: 404; 200×4 403×1 404×6 413×2 422×13 500×2 |
| `PUT /conversations/:id/mute` (server/routes/chat.ts:1263) | 65 | none | other-tenant: 404; 200×56 403×1 404×6 413×2 |
| `PUT /conversations/:id/archive` (server/routes/chat.ts:1293) | 65 | none | other-tenant: 404; 200×56 403×1 404×6 413×2 |
| `GET /conversations/:id/members` (server/routes/chat.ts:1329) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /workspaces/:id/chat-people` (server/routes/chat.ts:1350) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `PATCH /messages/:id` (server/routes/chat.ts:1366) | 32 | malformed JSON | other-tenant: 404; 403×8 404×6 413×2 422×14 500×2 |
| `PUT /messages/:id/reactions` (server/routes/chat.ts:1486) | 32 | malformed JSON | other-tenant: 404; 403×4 404×6 413×2 422×18 500×2 |
| `PUT /messages/:id/pin` (server/routes/chat.ts:1528) | 65 | none | other-tenant: 404; 403×57 404×6 413×2 |
| `POST /checkout` (server/routes/checkout.ts:151) | 26 | no Site Key (local) | 400×5 403×1 413×3 422×10 500×7 |
| `GET /checkout/gateways` (server/routes/checkout.ts:229) | 28 | none | 422×28 |
| `GET /checkout/:id` (server/routes/checkout.ts:238) | 33 | none | 404×33 |
| `GET /memberships` (server/routes/checkout.ts:331) | 28 | none | 200×27 401×1 |
| `POST /memberships/:id/cancel` (server/routes/checkout.ts:351) | 65 | NUL in path id, malformed JSON | other-tenant: 404; 403×1 404×59 413×2 500×3 |
| `GET /boards/:id/flows` (server/routes/flows.ts:165) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /boards/:id/flows` (server/routes/flows.ts:184) | 48 | malformed JSON, NUL byte | other-tenant: 404; 201×6 403×1 404×6 413×2 422×30 500×3 |
| `PATCH /flows/:id` (server/routes/flows.ts:211) | 28 | malformed JSON | other-tenant: 404; 200×3 403×1 404×6 413×2 422×14 500×2 |
| `POST /workspaces/:id/import/trello/dry-run` (server/routes/import-export.ts:528) | 63 | malformed JSON | other-tenant: 404; 200×9 403×1 404×6 413×2 422×43 500×2 |
| `POST /workspaces/:id/import/trello/start` (server/routes/import-export.ts:556) | 68 | malformed JSON | other-tenant: 404; 403×1 404×6 409×10 413×2 422×47 500×2 |
| `POST /boards/:id/import/trello/cards` (server/routes/import-export.ts:630) | 41 | malformed JSON | other-tenant: 422; 403×1 413×2 422×36 500×2 |
| `GET /boards/:id/export.json` (server/routes/import-export.ts:778) | 34 | none | other-tenant: 404; 200×20 401×1 404×6 429×7 |
| `GET /boards/:id/export.csv` (server/routes/import-export.ts:779) | 34 | none | other-tenant: 404; 401×1 404×6 429×27 |
| `POST /lanes/:id/copy` (server/routes/lane-actions.ts:98) | 32 | malformed JSON, lone surrogate, NUL byte | other-tenant: 404; 201×5 403×1 404×6 413×2 422×14 500×4 |
| `POST /lanes/:id/sort` (server/routes/lane-actions.ts:272) | 32 | malformed JSON | other-tenant: 404; 200×3 403×1 404×6 413×2 422×18 500×2 |
| `PUT /lanes/:id/prefs` (server/routes/lane-actions.ts:292) | 65 | malformed JSON | other-tenant: 422; 403×1 413×2 422×60 500×2 |
| `GET /workspaces/:id/members` (server/routes/members.ts:459) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /workspaces/:id/join-links` (server/routes/members.ts:669) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /workspaces/:id/join-links` (server/routes/members.ts:716) | 64 | malformed JSON | other-tenant: 404; 201×23 403×2 404×12 413×4 422×19 500×4 |
| `GET /workspaces/:id/invites` (server/routes/members.ts:803) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /workspaces/:id/invites` (server/routes/members.ts:855) | 65 | malformed JSON | other-tenant: 404; 201×8 403×1 404×6 413×2 422×1 429×45 500×2 |
| `POST /workspaces/:id/invites/:inviteId/email` (server/routes/members.ts:992) | 37 | malformed JSON | other-tenant: 404; 403×1 404×11 413×2 422×21 500×2 |
| `POST /invites/accept` (server/routes/members.ts:1123) | 26 | malformed JSON | 200×3 403×1 413×2 422×18 500×2 |
| `GET /morning-digest` (server/routes/morning-digest.ts:37) | 28 | none | 200×27 401×1 |
| `PATCH /morning-digest` (server/routes/morning-digest.ts:41) | 33 | malformed JSON | 200×6 403×1 413×2 422×22 500×2 |
| `GET /notification-email` (server/routes/notification-email.ts:33) | 28 | none | 200×27 401×1 |
| `PATCH /notification-email` (server/routes/notification-email.ts:37) | 22 | malformed JSON | 403×1 413×2 422×17 500×2 |
| `GET /notifications` (server/routes/notifications.ts:123) | 28 | none | 200×23 401×1 422×4 |
| `GET /notifications/unread-count` (server/routes/notifications.ts:205) | 28 | none | 200×27 401×1 |
| `POST /notifications/seen` (server/routes/notifications.ts:237) | 59 | none | 200×56 403×1 413×2 |
| `POST /notifications/read-all` (server/routes/notifications.ts:252) | 59 | malformed JSON | 200×54 403×1 413×2 500×2 |
| `POST /notifications/:id/read` (server/routes/notifications.ts:273) | 65 | none | other-tenant: 404; 200×56 403×1 404×6 413×2 |
| `GET /public/boards/:token` (server/routes/public-board.ts:116) | 33 | none | 404×33 |
| `GET /boards/:id/saved-filters` (server/routes/saved-filters.ts:238) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `POST /boards/:id/saved-filters` (server/routes/saved-filters.ts:255) | 39 | malformed JSON, NUL byte | other-tenant: 404; 201×6 403×1 404×6 413×2 422×21 500×3 |
| `PATCH /saved-filters/:id` (server/routes/saved-filters.ts:286) | 32 | malformed JSON, NUL byte | other-tenant: 404; 200×6 403×1 404×6 413×2 422×14 500×3 |
| `GET /workspaces/:id/search` (server/routes/search.ts:111) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `GET /my-day` (server/routes/search.ts:218) | 28 | none | 200×27 401×1 |
| `GET /site` (server/routes/site.ts:11) | 28 | none | 200×28 |
| `GET /user-search` (server/routes/user-search.ts:49) | 28 | none | 401×1 403×27 |
| `GET /workspaces/:id/audit` (server/routes/workspace-audit.ts:51) | 34 | none | other-tenant: 404; 200×27 401×1 404×6 |
| `PATCH /workspaces/:id` (server/routes/workspace-settings.ts:98) | 32 | malformed JSON, NUL byte | other-tenant: 404; 200×6 403×1 404×6 413×2 422×14 500×3 |
| `GET /workspaces/archived` (server/routes/workspace-settings.ts:128) | 28 | none | 200×27 401×1 |
| `GET /preferences` (server/routes/workspace-settings.ts:169) | 28 | none | 200×27 401×1 |
| `PATCH /preferences` (server/routes/workspace-settings.ts:174) | 26 | malformed JSON | 200×3 403×1 413×2 422×18 500×2 |
| `GET /admin/users` (platform/auth/admin.ts:190) | 29 | none | 200×27 401×1 403×1 |
| `GET /admin/users/:id` (platform/auth/admin.ts:229) | 34 | none | 200×27 401×1 403×1 404×5 |
| `GET /admin/roles` (platform/auth/admin.ts:397) | 29 | none | 200×27 401×1 403×1 |
| `GET /admin/permissions` (platform/auth/admin.ts:415) | 29 | none | 200×27 401×1 403×1 |
| `POST /admin/roles` (platform/auth/admin.ts:425) | 47 | malformed JSON | 403×16 413×2 422×27 500×2 |
| `PATCH /admin/roles/:slug` (platform/auth/admin.ts:460) | 32 | malformed JSON | 403×22 413×2 422×6 500×2 |
| `GET /admin/audit` (platform/auth/admin.ts:534) | 29 | none | 200×27 401×1 403×1 |
| `POST /auth/code` (platform/auth/code-routes.ts:84) | 26 | malformed JSON | 200×3 403×1 413×2 422×18 500×2 |
| `POST /auth/code/verify` (platform/auth/code-routes.ts:116) | 37 | malformed JSON | 401×2 403×1 413×2 422×29 429×1 500×2 |
| `GET /auth/owner` (platform/auth/owner.ts:156) | 28 | none | 303×28 |
| `POST /auth/owner` (platform/auth/owner.ts:163) | 26 | none | 401×23 403×1 413×2 |
| `GET /auth/csrf` (platform/auth/routes.ts:133) | 28 | none | 200×28 |
| `GET /auth/demo-login` (platform/auth/routes.ts:141) | 28 | none | 404×28 |
| `POST /auth/verify-email` (platform/auth/routes.ts:148) | 26 | malformed JSON | 400×21 403×1 413×2 500×2 |
| `POST /auth/resend-verification` (platform/auth/routes.ts:196) | 26 | malformed JSON | 202×3 403×1 413×2 422×18 500×2 |
| `POST /auth/login` (platform/auth/routes.ts:225) | 37 | malformed JSON | 401×8 403×1 413×2 422×24 500×2 |
| `GET /auth/me` (platform/auth/routes.ts:382) | 28 | none | 200×27 401×1 |
| `PATCH /auth/me` (platform/auth/routes.ts:387) | 26 | malformed JSON, NUL byte | 200×6 403×1 413×2 422×14 500×3 |
| `POST /auth/forgot-password` (platform/auth/routes.ts:408) | 26 | malformed JSON | 202×3 403×1 413×2 422×18 500×2 |
| `POST /auth/reset-password` (platform/auth/routes.ts:441) | 37 | malformed JSON | 400×32 403×1 413×2 500×2 |
| `POST /auth/change-password` (platform/auth/routes.ts:485) | 37 | malformed JSON | 403×1 413×2 422×29 429×3 500×2 |
| `POST /auth/login/two-factor` (platform/auth/security-routes.ts:144) | 37 | malformed JSON | 401×19 403×1 413×2 422×13 500×2 |
| `GET /auth/two-factor` (platform/auth/security-routes.ts:214) | 28 | none | 200×27 401×1 |
| `POST /auth/two-factor/setup` (platform/auth/security-routes.ts:228) | 26 | malformed JSON | 403×1 413×2 429×21 500×2 |
| `POST /auth/two-factor/enable` (platform/auth/security-routes.ts:248) | 26 | malformed JSON | 403×1 409×3 413×2 422×18 500×2 |
| `POST /auth/two-factor/disable` (platform/auth/security-routes.ts:282) | 26 | malformed JSON | 403×1 413×2 429×21 500×2 |
| `POST /auth/two-factor/recovery-codes` (platform/auth/security-routes.ts:299) | 26 | malformed JSON | 403×1 413×2 429×21 500×2 |
| `POST /auth/email` (platform/auth/security-routes.ts:313) | 37 | malformed JSON | 403×1 413×2 422×18 429×14 500×2 |
| `POST /auth/email/confirm` (platform/auth/security-routes.ts:375) | 26 | malformed JSON | 400×21 403×1 413×2 500×2 |
| `POST /auth/email/cancel` (platform/auth/security-routes.ts:408) | 26 | malformed JSON | 400×21 403×1 413×2 500×2 |
| `GET /auth/sessions` (platform/auth/security-routes.ts:436) | 28 | none | 200×27 401×1 |
| `POST /auth/delete-account` (platform/auth/security-routes.ts:476) | 37 | malformed JSON | 403×1 413×2 422×23 429×9 500×2 |
| `POST /auth/register` (platform/auth/sign-up.ts:166) | 48 | malformed JSON | 202×7 403×1 413×2 422×36 500×2 |
| `POST /auth/register/verify` (platform/auth/sign-up.ts:214) | 37 | malformed JSON | 401×2 403×1 413×2 422×29 429×1 500×2 |
| `GET /health` (server/app.ts:84) | 28 | none | 200×28 |
| `GET /me` (server/app.ts:95) | 28 | none | 200×28 |
| `GET /workspaces/:id/inbox` (removed (tests/integration/search.test.ts:110)) | 34 | none | other-tenant: 404; 404×34 |
| `POST /workspaces/:id/inbox/cards` (removed) | 65 | none | other-tenant: 404; 403×1 404×62 413×2 |
| `POST /inbox/cards/:id/triage` (removed) | 65 | none | other-tenant: 404; 403×1 404×62 413×2 |
| `DELETE /boards/:id/background` (server/routes/board-background.ts:149) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `DELETE /boards/:id/members/:userId` (server/routes/board-members.ts:319) | 13 | none | other-tenant: 404; 200×1 403×1 404×11 |
| `DELETE /boards/:id/invites/:inviteId` (server/routes/board-members.ts:564) | 13 | none | other-tenant: 404; 403×1 404×12 |
| `DELETE /boards/:id/invite-link` (server/routes/board-members.ts:612) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /boards/:id/share` (server/routes/board-share.ts:115) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /boards/:id/star` (server/routes/boards.ts:932) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `POST /lanes/:id/archive` (server/routes/boards.ts:1093) | 65 | none | other-tenant: 404; 200×10 403×1 404×52 413×2 |
| `POST /cards/:id/archive` (server/routes/boards.ts:1336) | 65 | none | other-tenant: 404; 200×1 403×1 404×61 413×2 |
| `POST /boards/:id/cards/bulk` (server/routes/card-bulk.ts:241) | 48 | malformed JSON | other-tenant: 404; 403×1 404×11 413×2 422×32 500×2 |
| `DELETE /cards/:id/watch` (server/routes/card-detail.ts:778) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /labels/:id` (server/routes/card-detail.ts:850) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /cards/:id/labels/:labelId` (server/routes/card-detail.ts:853) | 13 | none | other-tenant: 404; 403×1 404×12 |
| `DELETE /cards/:id/members/:userId` (server/routes/card-detail.ts:857) | 13 | none | other-tenant: 404; 403×1 404×12 |
| `DELETE /checklists/:id` (server/routes/card-detail.ts:897) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `DELETE /checklist-items/:id` (server/routes/card-detail.ts:1049) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `DELETE /comments/:id` (server/routes/card-detail.ts:1171) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `DELETE /comments/:id/reactions` (server/routes/card-detail.ts:1207) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `DELETE /attachments/:id` (server/routes/card-detail.ts:1364) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `DELETE /fields/:id` (server/routes/card-fields.ts:255) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /field-options/:id` (server/routes/card-fields.ts:288) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `POST /cards/:id/move-to-board` (server/routes/card-move-board.ts:104) | 28 | malformed JSON | other-tenant: 422; 403×1 413×2 422×23 500×2 |
| `DELETE /cards/:id/recurrence` (server/routes/card-recurrence.ts:105) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `DELETE /card-templates/:id` (server/routes/card-templates.ts:250) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /chat/attachments/:id` (server/routes/chat-files.ts:149) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `DELETE /conversations/:id/mute` (server/routes/chat.ts:1276) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /conversations/:id/archive` (server/routes/chat.ts:1305) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /messages/:id` (server/routes/chat.ts:1434) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /messages/:id/reactions` (server/routes/chat.ts:1514) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `DELETE /messages/:id/pin` (server/routes/chat.ts:1529) | 8 | none | other-tenant: 404; 403×1 404×7 |
| `DELETE /flows/:id` (server/routes/flows.ts:252) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `POST /lanes/:id/move-cards` (server/routes/lane-actions.ts:176) | 28 | malformed JSON | other-tenant: 404; 403×1 404×10 413×2 422×13 500×2 |
| `POST /lanes/:id/archive-cards` (server/routes/lane-actions.ts:242) | 65 | none | other-tenant: 404; 403×1 404×62 413×2 |
| `PATCH /workspaces/:id/members/:userId` (server/routes/members.ts:530) | 37 | malformed JSON | other-tenant: 404; 200×2 403×1 404×11 413×2 422×19 500×2 |
| `DELETE /workspaces/:id/members/:userId` (server/routes/members.ts:590) | 13 | none | other-tenant: 404; 200×1 403×1 404×11 |
| `POST /workspaces/:id/leave` (server/routes/members.ts:625) | 65 | none | other-tenant: 404; 403×1 404×6 409×56 413×2 |
| `DELETE /workspaces/:id/join-links/:linkId` (server/routes/members.ts:772) | 13 | none | other-tenant: 404; 200×1 403×1 404×11 |
| `DELETE /workspaces/:id/invites/:inviteId` (server/routes/members.ts:960) | 13 | none | other-tenant: 404; 200×1 403×1 404×11 |
| `DELETE /saved-filters/:id` (server/routes/saved-filters.ts:321) | 8 | none | other-tenant: 404; 200×1 403×1 404×6 |
| `POST /workspaces/:id/transfer` (server/routes/workspace-settings.ts:106) | 28 | malformed JSON | other-tenant: 404; 403×1 404×10 413×2 422×13 500×2 |
| `POST /workspaces/:id/archive` (server/routes/workspace-settings.ts:138) | 65 | malformed JSON | other-tenant: 422; 403×1 413×2 422×60 500×2 |
| `POST /workspaces/:id/restore` (server/routes/workspace-settings.ts:156) | 65 | none | other-tenant: 404; 403×1 404×62 413×2 |
| `PATCH /admin/users/:id` (platform/auth/admin.ts:236) | 32 | malformed JSON | 403×1 413×2 422×27 500×2 |
| `PUT /admin/users/:id/roles` (platform/auth/admin.ts:272) | 30 | malformed JSON | 200×4 403×2 404×5 413×2 422×15 500×2 |
| `POST /admin/users/:id/sessions/revoke` (platform/auth/admin.ts:335) | 65 | none | 200×56 403×2 404×5 413×2 |
| `POST /admin/users/:id/two-factor/disable` (platform/auth/admin.ts:362) | 65 | none | 200×56 403×2 404×5 413×2 |
| `DELETE /admin/roles/:slug` (platform/auth/admin.ts:520) | 8 | none | 403×8 |
| `POST /auth/refresh` (platform/auth/routes.ts:316) | 59 | none | 200×1 403×1 409×55 413×2 |
| `POST /auth/logout` (platform/auth/routes.ts:365) | 59 | none | 200×56 403×1 413×2 |
| `POST /auth/logout-all` (platform/auth/routes.ts:372) | 59 | none | 200×10 401×46 403×1 413×2 |
| `DELETE /auth/sessions/:id` (platform/auth/security-routes.ts:460) | 8 | none | other-tenant: 404; 403×1 404×7 |
