| endpoint | where | probes | 5xx | notes |
| --- | --- | --- | --- | --- |
| `GET /account/delete-preflight` | src/server/routes/account-preflight.ts:32 | 28 | 0 | 200x27 401x1 |
| `GET /billing/public-plans` | src/server/routes/billing.ts:146 | 28 | 0 | 200x28 |
| `GET /workspaces/:id/billing` | src/server/routes/billing.ts:153 | 34 | 0 | 200x27 401x1 404x6 |
| `POST /workspaces/:id/billing/checkout` | src/server/routes/billing.ts:177 | 32 | 5: malformed-json, empty-body-json-ct, ct-json-charset-weird, extras [{] | 403x1 404x6 413x2 422x18 500x5 |
| `GET /billing/mine` | src/server/routes/billing.ts:243 | 28 | 0 | 200x27 401x1 |
| `GET /billing/settings` | src/server/routes/billing.ts:268 | 28 | 0 | 401x1 403x27 |
| `PUT /billing/settings` | src/server/routes/billing.ts:274 | 4 | 0 | 403x1 413x2 422x1 |
| `GET /billing/plans` | src/server/routes/billing.ts:297 | 28 | 0 | 401x1 403x27 |
| `PATCH /billing/plans/:plan` | src/server/routes/billing.ts:303 | 10 | 0 | 403x1 413x2 422x7 |
| `GET /billing/workspaces` | src/server/routes/billing.ts:326 | 29 | 0 | 200x27 401x1 403x1 |
| `GET /boards/:id/access-request` | src/server/routes/board-access-requests.ts:64 | 34 | 0 | IDOR? idor:B-on-A->200; 200x33 401x1 |
| `POST /boards/:id/access-request` | src/server/routes/board-access-requests.ts:78 | 65 | 0 | IDOR? idor:B-on-A->202; 200x56 202x6 403x1 413x2 |
| `GET /boards/:id/access-requests` | src/server/routes/board-access-requests.ts:121 | 34 | 0 | limit=100000 -> 1 items; 200x27 401x1 404x6 |
| `POST /access-requests/:id/approve` | src/server/routes/board-access-requests.ts:145 | 32 | 2: malformed-json, empty-body-json-ct [{] | 403x1 404x17 413x2 422x10 500x2 |
| `POST /access-requests/:id/decline` | src/server/routes/board-access-requests.ts:201 | 65 | 0 | 403x1 404x62 413x2 |
| `POST /boards/:id/background/upload` | src/server/routes/board-background.ts:45 | 50 | 2: malformed-json, empty-body-json-ct [{] | 201x8 403x1 404x6 413x2 422x31 500x2 |
| `POST /boards/:id/background/:uploadId/complete` | src/server/routes/board-background.ts:72 | 70 | 0 | 403x1 404x67 413x2 |
| `GET /boards/:id/background` | src/server/routes/board-background.ts:127 | 34 | 0 | 401x1 404x33 |
| `GET /workspaces/:id/boards/archived` | src/server/routes/board-extras.ts:61 | 34 | 0 | limit=100000 -> 0 items; 200x27 401x1 404x6 |
| `GET /boards/:id/archived-cards` | src/server/routes/board-extras.ts:108 | 34 | 0 | limit=100000 -> 0 items; 200x27 401x1 404x6 |
| `GET /boards/:id/archived-lanes` | src/server/routes/board-extras.ts:134 | 34 | 0 | limit=100000 -> 0 items; 200x27 401x1 404x6 |
| `POST /lanes/:id/restore` | src/server/routes/board-extras.ts:163 | 65 | 0 | 403x1 404x62 413x2 |
| `POST /boards/:id/duplicate` | src/server/routes/board-extras.ts:204 | 65 | 2: malformed-json, empty-body-json-ct [Malformed JSON in request body] | 201x8 403x1 404x6 409x40 413x2 422x6 500x2 |
| `GET /boards/:id/members` | src/server/routes/board-members.ts:160 | 34 | 0 | 200x27 401x1 404x6 |
| `GET /boards/:id/members/candidates` | src/server/routes/board-members.ts:227 | 34 | 0 | limit=100000 -> 1 items; 200x27 401x1 404x6 |
| `PUT /boards/:id/members/:userId` | src/server/routes/board-members.ts:246 | 37 | 2: malformed-json, empty-body-json-ct [{] | 200x2 403x1 404x11 413x2 422x19 500x2 |
| `POST /boards/:id/join` | src/server/routes/board-members.ts:368 | 65 | 0 | 200x56 403x1 404x6 413x2 |
| `PATCH /boards/:id/sharing` | src/server/routes/board-members.ts:403 | 28 | 2: malformed-json, empty-body-json-ct [{] | 200x3 403x1 404x6 413x2 422x14 500x2 |
| `GET /boards/:id/invites` | src/server/routes/board-members.ts:419 | 34 | 0 | limit=100000 -> 1 items; 200x27 401x1 404x6 |
| `POST /boards/:id/invites` | src/server/routes/board-members.ts:442 | 43 | 2: malformed-json, empty-body-json-ct [{] | 201x4 403x1 404x6 413x2 422x28 500x2 |
| `GET /boards/:id/invite-link` | src/server/routes/board-members.ts:580 | 34 | 0 | 200x27 401x1 404x6 |
| `POST /boards/:id/invite-link` | src/server/routes/board-members.ts:591 | 50 | 4: malformed-json, empty-body-json-ct [{] [Malformed JSON in request body] | 201x18 403x2 404x12 413x4 422x10 500x4 |
| `GET /guest-boards` | src/server/routes/board-members.ts:628 | 28 | 0 | limit=100000 -> 0 items; 200x27 401x1 |
| `GET /boards/:id/people` | src/server/routes/board-people.ts:29 | 34 | 0 | limit=100000 -> 2 items; 200x27 401x1 404x6 |
| `GET /boards/:id/share` | src/server/routes/board-share.ts:52 | 34 | 0 | 200x27 401x1 404x6 |
| `POST /boards/:id/share` | src/server/routes/board-share.ts:66 | 65 | 0 | 200x9 403x1 404x6 413x2 429x47 |
| `GET /boards/:id/stale-days` | src/server/routes/board-stale.ts:33 | 34 | 0 | 200x27 401x1 404x6 |
| `PUT /boards/:id/stale-days` | src/server/routes/board-stale.ts:46 | 28 | 2: malformed-json, empty-body-json-ct [{] | 200x4 403x1 404x6 413x2 422x13 500x2 |
| `GET /boards/:id/workload` | src/server/routes/board-workload.ts:73 | 34 | 0 | 200x27 401x1 404x6 |
| `GET /workspaces` | src/server/routes/boards.ts:650 | 28 | 0 | limit=100000 -> 2 items; 200x27 401x1 |
| `POST /workspaces` | src/server/routes/boards.ts:661 | 26 | 3: malformed-json, empty-body-json-ct, poison:name=nul [{] | 201x6 403x1 413x2 422x14 500x3 |
| `GET /workspaces/:id/boards` | src/server/routes/boards.ts:682 | 34 | 0 | limit=100000 -> 10 items; 200x27 401x1 404x6 |
| `POST /workspaces/:id/boards` | src/server/routes/boards.ts:713 | 41 | 2: malformed-json, empty-body-json-ct [{] | 403x1 404x6 409x9 413x2 422x21 500x2 |
| `GET /boards/:id` | src/server/routes/boards.ts:770 | 34 | 0 | 200x27 401x1 404x6 |
| `PATCH /boards/:id` | src/server/routes/boards.ts:874 | 32 | 3: malformed-json, empty-body-json-ct, poison:name=nul [{] | format: 422-no-fields@422:ct-none; 422-no-fields@422:ct-text; 422-no-fields@422:ct-form (+1); 200x6 403x1 404x6 413x2 422x14 500x3 |
| `PUT /boards/:id/star` | src/server/routes/boards.ts:919 | 65 | 9: malformed-json, ct-text, json-null, json-array [{] | 200x47 403x1 404x6 413x2 500x9 |
| `GET /boards/:id/rev` | src/server/routes/boards.ts:941 | 34 | 0 | 200x27 401x1 404x6 |
| `GET /boards/:id/changes` | src/server/routes/boards.ts:951 | 34 | 0 | 401x1 404x6 422x27 |
| `POST /boards/:id/lanes` | src/server/routes/boards.ts:1008 | 32 | 3: malformed-json, empty-body-json-ct, poison:name=nul [{] | 201x6 403x1 404x6 413x2 422x14 500x3 |
| `PATCH /lanes/:id` | src/server/routes/boards.ts:1041 | 32 | 3: malformed-json, empty-body-json-ct, poison:name=nul [{] | format: 422-no-fields@422:ct-none; 422-no-fields@422:ct-form; 422-no-fields@422:ct-text (+1); 200x6 403x1 404x6 413x2 422x14 500x3 |
| `POST /lanes/:id/move` | src/server/routes/boards.ts:1063 | 46 | 4: malformed-json, empty-body-json-ct [{] [Malformed JSON in request body] | 200x19 403x2 404x12 409x1 413x4 422x4 500x4 |
| `GET /lanes/:id/cards` | src/server/routes/boards.ts:1108 | 34 | 0 | limit=100000 -> 2 items; 200x27 401x1 404x6 |
| `POST /lanes/:id/cards` | src/server/routes/boards.ts:1133 | 32 | 3: malformed-json, empty-body-json-ct, poison:title=nul [{] | 201x6 403x1 404x6 413x2 422x14 500x3 |
| `PATCH /cards/:id` | src/server/routes/boards.ts:1189 | 50 | 4: malformed-json, empty-body-json-ct [{] [Malformed JSON in request body] | 200x3 403x2 404x12 413x4 422x25 500x4 |
| `POST /cards/:id/move` | src/server/routes/boards.ts:1233 | 35 | 2: malformed-json, empty-body-json-ct [{] | 200x5 403x1 404x7 409x1 413x2 422x17 500x2 |
| `POST /cards/:id/restore` | src/server/routes/boards.ts:1337 | 65 | 0 | 403x1 404x62 413x2 |
| `GET /boards/:id/labels` | src/server/routes/card-bulk.ts:229 | 34 | 0 | limit=100000 -> 1 items; 200x27 401x1 404x6 |
| `GET /cards/:id/detail` | src/server/routes/card-detail.ts:617 | 34 | 0 | 200x27 401x1 404x6 |
| `PATCH /cards/:id/details` | src/server/routes/card-detail.ts:699 | 32 | 3: malformed-json, empty-body-json-ct, poison:title=nul [{] | 200x6 403x1 404x6 413x2 422x14 500x3 |
| `PUT /cards/:id/watch` | src/server/routes/card-detail.ts:771 | 65 | 0 | 200x56 403x1 404x6 413x2 |
| `GET /cards/:id/activity` | src/server/routes/card-detail.ts:785 | 34 | 0 | limit=100000 -> 20 items; 200x27 401x1 404x6 |
| `GET /cards/:id/people` | src/server/routes/card-detail.ts:805 | 34 | 0 | limit=100000 -> 2 items; 200x27 401x1 404x6 |
| `POST /boards/:id/labels` | src/server/routes/card-detail.ts:827 | 43 | 3: malformed-json, empty-body-json-ct, poison:name=nul [{] | 201x8 403x1 404x6 413x2 422x23 500x3 |
| `PATCH /labels/:id` | src/server/routes/card-detail.ts:849 | 32 | 3: malformed-json, empty-body-json-ct, poison:name=nul [{] | 200x7 403x1 404x6 413x2 422x13 500x3 |
| `PUT /cards/:id/labels/:labelId` | src/server/routes/card-detail.ts:852 | 70 | 0 | 200x56 403x1 404x11 413x2 |
| `PUT /cards/:id/members/:userId` | src/server/routes/card-detail.ts:856 | 70 | 0 | 200x56 403x1 404x11 413x2 |
| `POST /cards/:id/checklists` | src/server/routes/card-detail.ts:860 | 32 | 4: malformed-json, empty-body-json-ct, poison:title=nul, poison:title=surrogate [{] | 201x5 403x1 404x6 413x2 422x14 500x4 |
| `PATCH /checklists/:id` | src/server/routes/card-detail.ts:878 | 32 | 3: malformed-json, empty-body-json-ct, poison:title=nul [{] | 200x6 403x1 404x6 413x2 422x14 500x3 |
| `POST /checklists/:id/items` | src/server/routes/card-detail.ts:917 | 32 | 3: malformed-json, empty-body-json-ct, poison:text=nul [{] | 201x6 403x1 404x6 413x2 422x14 500x3 |
| `PATCH /checklist-items/:id` | src/server/routes/card-detail.ts:970 | 28 | 2: malformed-json, empty-body-json-ct [{] | 200x3 403x1 404x6 413x2 422x14 500x2 |
| `GET /cards/:id/comments` | src/server/routes/card-detail.ts:1069 | 34 | 0 | limit=100000 -> 2 items; 200x27 401x1 404x6 |
| `POST /cards/:id/comments` | src/server/routes/card-detail.ts:1089 | 32 | 3: malformed-json, empty-body-json-ct, poison:body=nul [Malformed JSON in request body] [prisma P2039] | 201x6 403x1 404x6 413x2 422x14 500x3 |
| `PATCH /comments/:id` | src/server/routes/card-detail.ts:1138 | 32 | 3: malformed-json, empty-body-json-ct, poison:body=nul [{] | 200x6 403x1 404x6 413x2 422x14 500x3 |
| `PUT /comments/:id/reactions` | src/server/routes/card-detail.ts:1190 | 32 | 2: malformed-json, empty-body-json-ct [{] | 200x3 403x1 404x6 413x2 422x18 500x2 |
| `POST /cards/:id/attachments/link` | src/server/routes/card-detail.ts:1220 | 32 | 2: malformed-json, empty-body-json-ct [{] | 201x3 403x1 404x6 413x2 422x18 500x2 |
| `POST /cards/:id/attachments/upload` | src/server/routes/card-detail.ts:1241 | 50 | 2: malformed-json, empty-body-json-ct [{] | 201x4 403x1 404x6 413x2 422x31 429x4 500x2 |
| `POST /attachments/:id/complete` | src/server/routes/card-detail.ts:1281 | 65 | 0 | 403x1 404x62 413x2 |
| `GET /attachments/:id/view` | src/server/routes/card-detail.ts:1329 | 34 | 0 | 401x1 404x33 |
| `PATCH /attachments/:id` | src/server/routes/card-detail.ts:1345 | 32 | 2: malformed-json, empty-body-json-ct [{] | 200x7 403x1 404x6 413x2 422x14 500x2 |
| `PUT /cards/:id/cover` | src/server/routes/card-detail.ts:1396 | 28 | 2: malformed-json, empty-body-json-ct [{] | 200x1 403x1 404x6 413x2 422x16 500x2 |
| `GET /boards/:id/field-values` | src/server/routes/card-fields.ts:134 | 34 | 0 | 200x23 401x1 404x6 422x4 |
| `POST /boards/:id/fields` | src/server/routes/card-fields.ts:191 | 43 | 3: malformed-json, empty-body-json-ct, poison:name=nul [{] | 201x6 403x1 404x6 413x2 422x25 500x3 |
| `PUT /boards/:id/fields/order` | src/server/routes/card-fields.ts:219 | 30 | 2: malformed-json, empty-body-json-ct [{] | 403x1 404x6 409x3 413x2 422x16 500x2 |
| `PATCH /fields/:id` | src/server/routes/card-fields.ts:240 | 32 | 4: malformed-json, empty-body-json-ct, poison:name=nul, poison:name=surrogate [{] | 200x5 403x1 404x6 413x2 422x14 500x4 |
| `POST /fields/:id/options` | src/server/routes/card-fields.ts:268 | 43 | 3: malformed-json, empty-body-json-ct, poison:name=nul [{] | 201x6 403x1 404x6 413x2 422x25 500x3 |
| `PATCH /field-options/:id` | src/server/routes/card-fields.ts:287 | 32 | 3: malformed-json, empty-body-json-ct, poison:name=nul [{] | 200x6 403x1 404x6 413x2 422x14 500x3 |
| `POST /cards/:id/copy` | src/server/routes/card-fields.ts:291 | 65 | 0 | 201x56 403x1 404x6 413x2 |
| `PUT /cards/:id/fields/:fieldId` | src/server/routes/card-fields.ts:343 | 37 | 3: malformed-json, empty-body-json-ct, poison:value=nul [{] | 200x7 403x1 404x11 413x2 422x13 500x3 |
| `POST /cards/:id/copy-to-board` | src/server/routes/card-move-board.ts:209 | 35 | 2: malformed-json, empty-body-json-ct [{] | 403x1 404x11 413x2 422x19 500x2 |
| `GET /cards/:id/recurrence` | src/server/routes/card-recurrence.ts:60 | 34 | 0 | 200x27 401x1 404x6 |
| `PUT /cards/:id/recurrence` | src/server/routes/card-recurrence.ts:68 | 57 | 2: malformed-json, empty-body-json-ct [{] | 200x6 403x1 404x6 413x2 422x40 500x2 |
| `GET /workspaces/:id/card-templates` | src/server/routes/card-templates.ts:135 | 34 | 0 | limit=100000 -> 1 items; 200x27 401x1 404x6 |
| `POST /workspaces/:id/card-templates` | src/server/routes/card-templates.ts:144 | 39 | 3: malformed-json, empty-body-json-ct, poison:name=nul [{] | 201x7 403x1 404x6 413x2 422x20 500x3 |
| `POST /cards/:id/save-template` | src/server/routes/card-templates.ts:153 | 32 | 3: malformed-json, empty-body-json-ct, poison:name=nul [{] | 201x6 403x1 404x6 413x2 422x14 500x3 |
| `POST /cards/:id/apply-template` | src/server/routes/card-templates.ts:200 | 28 | 2: malformed-json, empty-body-json-ct [{] | 200x1 403x1 413x2 422x22 500x2 |
| `GET /conversations/:id` | src/server/routes/chat-extras.ts:60 | 34 | 0 | 200x27 401x1 404x6 |
| `GET /workspaces/:id/members/search` | src/server/routes/chat-extras.ts:106 | 34 | 0 | limit=100000 -> 2 items; 200x26 401x1 404x6 422x1 |
| `GET /cards/refs` | src/server/routes/chat-extras.ts:129 | 28 | 0 | 422x28 |
| `POST /messages/:id/card` | src/server/routes/chat-extras.ts:152 | 28 | 2: malformed-json, empty-body-json-ct [{] | 201x3 403x1 404x7 413x2 422x13 500x2 |
| `POST /conversations/:id/attachments` | src/server/routes/chat-files.ts:71 | 50 | 2: malformed-json, empty-body-json-ct [{] | 403x1 404x6 413x2 422x31 429x8 500x2 |
| `POST /chat/attachments/:id/complete` | src/server/routes/chat-files.ts:109 | 65 | 0 | 403x1 404x62 413x2 |
| `GET /chat/attachments/:id/view` | src/server/routes/chat-files.ts:161 | 34 | 0 | 401x1 404x33 |
| `GET /chat/pulse` | src/server/routes/chat.ts:822 | 28 | 0 | limit=100000 -> 12 items; 200x27 401x1 |
| `GET /workspaces/:id/conversations` | src/server/routes/chat.ts:838 | 34 | 0 | limit=100000 -> 3 items; 200x27 401x1 404x6 |
| `POST /workspaces/:id/conversations` | src/server/routes/chat.ts:889 | 43 | 2: malformed-json, empty-body-json-ct [{] | 201x7 403x1 404x6 413x2 422x25 500x2 |
| `GET /boards/:id/conversation` | src/server/routes/chat.ts:1015 | 34 | 0 | 200x27 401x1 404x6 |
| `POST /boards/:id/conversation` | src/server/routes/chat.ts:1030 | 65 | 0 | 200x56 403x1 404x6 413x2 |
| `GET /conversations/:id/messages` | src/server/routes/chat.ts:1055 | 34 | 0 | limit=100000 -> 1 items; 200x27 401x1 404x6 |
| `POST /conversations/:id/messages` | src/server/routes/chat.ts:1096 | 43 | 2: malformed-json, empty-body-json-ct [{] [Malformed JSON in request body] | 200x6 201x1 403x1 404x6 413x2 422x25 500x2 |
| `POST /conversations/:id/read` | src/server/routes/chat.ts:1252 | 28 | 2: malformed-json, empty-body-json-ct [{] | 200x4 403x1 404x6 413x2 422x13 500x2 |
| `PUT /conversations/:id/mute` | src/server/routes/chat.ts:1263 | 65 | 0 | 200x56 403x1 404x6 413x2 |
| `PUT /conversations/:id/archive` | src/server/routes/chat.ts:1293 | 65 | 0 | 200x56 403x1 404x6 413x2 |
| `GET /conversations/:id/members` | src/server/routes/chat.ts:1329 | 34 | 0 | limit=100000 -> 0 items; 200x27 401x1 404x6 |
| `GET /workspaces/:id/chat-people` | src/server/routes/chat.ts:1350 | 34 | 0 | limit=100000 -> 2 items; 200x27 401x1 404x6 |
| `PATCH /messages/:id` | src/server/routes/chat.ts:1366 | 32 | 2: malformed-json, empty-body-json-ct [{] | 403x8 404x6 413x2 422x14 500x2 |
| `PUT /messages/:id/reactions` | src/server/routes/chat.ts:1486 | 32 | 2: malformed-json, empty-body-json-ct [{] | 403x4 404x6 413x2 422x18 500x2 |
| `PUT /messages/:id/pin` | src/server/routes/chat.ts:1528 | 65 | 0 | 403x57 404x6 413x2 |
| `POST /checkout` | src/server/routes/checkout.ts:151 | 26 | 7: ct-text, ct-form, ct-none, ct-json-charset-weird [{] | 400x5 403x1 413x3 422x10 500x7 |
| `GET /checkout/gateways` | src/server/routes/checkout.ts:229 | 28 | 0 | format: 422-no-fields@422:unauth; 422-no-fields@422:valid; 422-no-fields@422:q:limit=-1 (+25); 422x28 |
| `GET /checkout/:id` | src/server/routes/checkout.ts:238 | 33 | 0 | 404x33 |
| `GET /memberships` | src/server/routes/checkout.ts:331 | 28 | 0 | 200x27 401x1 |
| `POST /memberships/:id/cancel` | src/server/routes/checkout.ts:351 | 65 | 3: id:id= , malformed-json, empty-body-json-ct [{] [Malformed JSON in request body] | 403x1 404x59 413x2 500x3 |
| `GET /boards/:id/flows` | src/server/routes/flows.ts:165 | 34 | 0 | limit=100000 -> 1 items; 200x27 401x1 404x6 |
| `POST /boards/:id/flows` | src/server/routes/flows.ts:184 | 48 | 3: malformed-json, empty-body-json-ct, poison:name=nul [{] | 201x6 403x1 404x6 413x2 422x30 500x3 |
| `PATCH /flows/:id` | src/server/routes/flows.ts:211 | 28 | 2: malformed-json, empty-body-json-ct [{] | 200x3 403x1 404x6 413x2 422x14 500x2 |
| `POST /workspaces/:id/import/trello/dry-run` | src/server/routes/import-export.ts:528 | 63 | 2: malformed-json, empty-body-json-ct [{] | 200x9 403x1 404x6 413x2 422x43 500x2 |
| `POST /workspaces/:id/import/trello/start` | src/server/routes/import-export.ts:556 | 68 | 2: malformed-json, empty-body-json-ct [{] | 403x1 404x6 409x10 413x2 422x47 500x2 |
| `POST /boards/:id/import/trello/cards` | src/server/routes/import-export.ts:630 | 41 | 2: malformed-json, empty-body-json-ct [{] | 403x1 413x2 422x36 500x2 |
| `GET /boards/:id/export.json` | src/server/routes/import-export.ts:778 | 34 | 0 | 200x20 401x1 404x6 429x7 |
| `GET /boards/:id/export.csv` | src/server/routes/import-export.ts:779 | 34 | 0 | 401x1 404x6 429x27 |
| `POST /lanes/:id/copy` | src/server/routes/lane-actions.ts:98 | 32 | 4: malformed-json, empty-body-json-ct, poison:name=surrogate, poison:name=nul [{] | 201x5 403x1 404x6 413x2 422x14 500x4 |
| `POST /lanes/:id/sort` | src/server/routes/lane-actions.ts:272 | 32 | 2: malformed-json, empty-body-json-ct [{] | 200x3 403x1 404x6 413x2 422x18 500x2 |
| `PUT /lanes/:id/prefs` | src/server/routes/lane-actions.ts:292 | 65 | 2: malformed-json, empty-body-json-ct [{] | 403x1 413x2 422x60 500x2 |
| `GET /workspaces/:id/members` | src/server/routes/members.ts:459 | 34 | 0 | limit=100000 -> 2 items; 200x27 401x1 404x6 |
| `GET /workspaces/:id/join-links` | src/server/routes/members.ts:669 | 34 | 0 | limit=100000 -> 1 items; 200x27 401x1 404x6 |
| `POST /workspaces/:id/join-links` | src/server/routes/members.ts:716 | 64 | 4: malformed-json, empty-body-json-ct [{] | 201x23 403x2 404x12 413x4 422x19 500x4 |
| `GET /workspaces/:id/invites` | src/server/routes/members.ts:803 | 34 | 0 | limit=100000 -> 1 items; 200x27 401x1 404x6 |
| `POST /workspaces/:id/invites` | src/server/routes/members.ts:855 | 65 | 2: malformed-json, empty-body-json-ct [{] | 201x8 403x1 404x6 413x2 422x1 429x45 500x2 |
| `POST /workspaces/:id/invites/:inviteId/email` | src/server/routes/members.ts:992 | 37 | 2: malformed-json, empty-body-json-ct [{] | 403x1 404x11 413x2 422x21 500x2 |
| `POST /invites/accept` | src/server/routes/members.ts:1123 | 26 | 2: malformed-json, empty-body-json-ct [{] | 200x3 403x1 413x2 422x18 500x2 |
| `GET /morning-digest` | src/server/routes/morning-digest.ts:37 | 28 | 0 | 200x27 401x1 |
| `PATCH /morning-digest` | src/server/routes/morning-digest.ts:41 | 33 | 2: malformed-json, empty-body-json-ct [{] | 200x6 403x1 413x2 422x22 500x2 |
| `GET /notification-email` | src/server/routes/notification-email.ts:33 | 28 | 0 | 200x27 401x1 |
| `PATCH /notification-email` | src/server/routes/notification-email.ts:37 | 22 | 2: malformed-json, empty-body-json-ct [{] | 403x1 413x2 422x17 500x2 |
| `GET /notifications` | src/server/routes/notifications.ts:123 | 28 | 0 | limit=100000 -> 4 items; 200x23 401x1 422x4 |
| `GET /notifications/unread-count` | src/server/routes/notifications.ts:205 | 28 | 0 | 200x27 401x1 |
| `POST /notifications/seen` | src/server/routes/notifications.ts:237 | 59 | 0 | 200x56 403x1 413x2 |
| `POST /notifications/read-all` | src/server/routes/notifications.ts:252 | 59 | 2: malformed-json, empty-body-json-ct [{] | 200x54 403x1 413x2 500x2 |
| `POST /notifications/:id/read` | src/server/routes/notifications.ts:273 | 65 | 0 | 200x56 403x1 404x6 413x2 |
| `GET /public/boards/:token` | src/server/routes/public-board.ts:116 | 33 | 0 | 404x33 |
| `GET /boards/:id/saved-filters` | src/server/routes/saved-filters.ts:238 | 34 | 0 | limit=100000 -> 1 items; 200x27 401x1 404x6 |
| `POST /boards/:id/saved-filters` | src/server/routes/saved-filters.ts:255 | 39 | 3: malformed-json, empty-body-json-ct, poison:name=nul [{] | 201x6 403x1 404x6 413x2 422x21 500x3 |
| `PATCH /saved-filters/:id` | src/server/routes/saved-filters.ts:286 | 32 | 3: malformed-json, empty-body-json-ct, poison:name=nul [{] | 200x6 403x1 404x6 413x2 422x14 500x3 |
| `GET /workspaces/:id/search` | src/server/routes/search.ts:111 | 34 | 0 | 200x27 401x1 404x6 |
| `GET /my-day` | src/server/routes/search.ts:218 | 28 | 0 | limit=100000 -> 57 items; 200x27 401x1 |
| `GET /site` | src/server/routes/site.ts:11 | 28 | 0 | 200x28 |
| `GET /user-search` | src/server/routes/user-search.ts:49 | 28 | 0 | 401x1 403x27 |
| `GET /workspaces/:id/audit` | src/server/routes/workspace-audit.ts:51 | 34 | 0 | 200x27 401x1 404x6 |
| `PATCH /workspaces/:id` | src/server/routes/workspace-settings.ts:98 | 32 | 3: malformed-json, empty-body-json-ct, poison:name=nul [{] | 200x6 403x1 404x6 413x2 422x14 500x3 |
| `GET /workspaces/archived` | src/server/routes/workspace-settings.ts:128 | 28 | 0 | limit=100000 -> 0 items; 200x27 401x1 |
| `GET /preferences` | src/server/routes/workspace-settings.ts:169 | 28 | 0 | 200x27 401x1 |
| `PATCH /preferences` | src/server/routes/workspace-settings.ts:174 | 26 | 2: malformed-json, empty-body-json-ct [{] | 200x3 403x1 413x2 422x18 500x2 |
| `GET /admin/users` | src/platform/auth/admin.ts:190 | 29 | 0 | 200x27 401x1 403x1 |
| `GET /admin/users/:id` | src/platform/auth/admin.ts:229 | 34 | 0 | 200x27 401x1 403x1 404x5 |
| `GET /admin/roles` | src/platform/auth/admin.ts:397 | 29 | 0 | 200x27 401x1 403x1 |
| `GET /admin/permissions` | src/platform/auth/admin.ts:415 | 29 | 0 | 200x27 401x1 403x1 |
| `POST /admin/roles` | src/platform/auth/admin.ts:425 | 47 | 2: malformed-json, empty-body-json-ct [{] | 403x16 413x2 422x27 500x2 |
| `PATCH /admin/roles/:slug` | src/platform/auth/admin.ts:460 | 32 | 2: malformed-json, empty-body-json-ct [{] | 403x22 413x2 422x6 500x2 |
| `GET /admin/audit` | src/platform/auth/admin.ts:534 | 29 | 0 | 200x27 401x1 403x1 |
| `POST /auth/code` | src/platform/auth/code-routes.ts:84 | 26 | 2: malformed-json, empty-body-json-ct [{] | LEAK? emails:name@example.com (json-array, as Z); emails:name@example.com (json-string, as Z); 200x3 403x1 413x2 422x18 500x2 |
| `POST /auth/code/verify` | src/platform/auth/code-routes.ts:116 | 37 | 2: malformed-json, empty-body-json-ct [{] | LEAK? emails:name@example.com (json-array, as Z); emails:name@example.com (json-string, as Z); 401x2 403x1 413x2 422x29 429x1 500x2 |
| `GET /auth/owner` | src/platform/auth/owner.ts:156 | 28 | 0 | 303x28 |
| `POST /auth/owner` | src/platform/auth/owner.ts:163 | 26 | 0 | 401x23 403x1 413x2 |
| `GET /auth/csrf` | src/platform/auth/routes.ts:133 | 28 | 0 | 200x28 |
| `GET /auth/demo-login` | src/platform/auth/routes.ts:141 | 28 | 0 | 404x28 |
| `POST /auth/verify-email` | src/platform/auth/routes.ts:148 | 26 | 2: malformed-json, empty-body-json-ct [{] | 400x21 403x1 413x2 500x2 |
| `POST /auth/resend-verification` | src/platform/auth/routes.ts:196 | 26 | 2: malformed-json, empty-body-json-ct [{] | LEAK? emails:name@example.com (json-array, as Z); emails:name@example.com (json-string, as Z); 202x3 403x1 413x2 422x18 500x2 |
| `POST /auth/login` | src/platform/auth/routes.ts:225 | 37 | 2: malformed-json, empty-body-json-ct [{] | LEAK? emails:name@example.com (json-null, as Z); emails:name@example.com (json-array, as Z); 401x8 403x1 413x2 422x24 500x2 |
| `GET /auth/me` | src/platform/auth/routes.ts:382 | 28 | 0 | 200x27 401x1 |
| `PATCH /auth/me` | src/platform/auth/routes.ts:387 | 26 | 3: malformed-json, empty-body-json-ct, poison:name=nul [{] | 200x6 403x1 413x2 422x14 500x3 |
| `POST /auth/forgot-password` | src/platform/auth/routes.ts:408 | 26 | 2: malformed-json, empty-body-json-ct [{] | LEAK? emails:name@example.com (json-array, as Z); emails:name@example.com (json-null, as Z); 202x3 403x1 413x2 422x18 500x2 |
| `POST /auth/reset-password` | src/platform/auth/routes.ts:441 | 37 | 2: malformed-json, empty-body-json-ct [{] | 400x32 403x1 413x2 500x2 |
| `POST /auth/change-password` | src/platform/auth/routes.ts:485 | 37 | 2: malformed-json, empty-body-json-ct [{] | 403x1 413x2 422x29 429x3 500x2 |
| `POST /auth/login/two-factor` | src/platform/auth/security-routes.ts:144 | 37 | 2: malformed-json, empty-body-json-ct [{] | 401x19 403x1 413x2 422x13 500x2 |
| `GET /auth/two-factor` | src/platform/auth/security-routes.ts:214 | 28 | 0 | 200x27 401x1 |
| `POST /auth/two-factor/setup` | src/platform/auth/security-routes.ts:228 | 26 | 2: malformed-json, empty-body-json-ct [{] | 403x1 413x2 429x21 500x2 |
| `POST /auth/two-factor/enable` | src/platform/auth/security-routes.ts:248 | 26 | 2: malformed-json, empty-body-json-ct [{] | 403x1 409x3 413x2 422x18 500x2 |
| `POST /auth/two-factor/disable` | src/platform/auth/security-routes.ts:282 | 26 | 2: malformed-json, empty-body-json-ct [{] | 403x1 413x2 429x21 500x2 |
| `POST /auth/two-factor/recovery-codes` | src/platform/auth/security-routes.ts:299 | 26 | 2: malformed-json, empty-body-json-ct [{] | 403x1 413x2 429x21 500x2 |
| `POST /auth/email` | src/platform/auth/security-routes.ts:313 | 37 | 2: malformed-json, empty-body-json-ct [{] | LEAK? emails:name@example.com (json-array, as Z); emails:name@example.com (json-string, as Z); 403x1 413x2 422x18 429x14 500x2 |
| `POST /auth/email/confirm` | src/platform/auth/security-routes.ts:375 | 26 | 2: malformed-json, empty-body-json-ct [{] | 400x21 403x1 413x2 500x2 |
| `POST /auth/email/cancel` | src/platform/auth/security-routes.ts:408 | 26 | 2: malformed-json, empty-body-json-ct [{] | 400x21 403x1 413x2 500x2 |
| `GET /auth/sessions` | src/platform/auth/security-routes.ts:436 | 28 | 0 | 200x27 401x1 |
| `POST /auth/delete-account` | src/platform/auth/security-routes.ts:476 | 37 | 2: malformed-json, empty-body-json-ct [{] | 403x1 413x2 422x23 429x9 500x2 |
| `POST /auth/register` | src/platform/auth/sign-up.ts:166 | 48 | 2: malformed-json, empty-body-json-ct [{] | LEAK? emails:name@example.com (json-array, as Z); emails:name@example.com (json-string, as Z); 202x7 403x1 413x2 422x36 500x2 |
| `POST /auth/register/verify` | src/platform/auth/sign-up.ts:214 | 37 | 2: malformed-json, empty-body-json-ct [{] | LEAK? emails:name@example.com (json-null, as Z); emails:name@example.com (json-number, as Z); 401x2 403x1 413x2 422x29 429x1 500x2 |
| `GET /health` | src/server/app.ts:84 | 28 | 0 | 200x28 |
| `GET /me` | src/server/app.ts:95 | 28 | 0 | 200x28 |
| `GET /workspaces/:id/inbox` | removed (tests/integration/search.test.ts:110) | 34 | 0 | 404x34 |
| `POST /workspaces/:id/inbox/cards` | removed | 65 | 0 | 403x1 404x62 413x2 |
| `POST /inbox/cards/:id/triage` | removed | 65 | 0 | 403x1 404x62 413x2 |
| `DELETE /boards/:id/background` | src/server/routes/board-background.ts:149 | 8 | 0 | 403x1 404x7 |
| `DELETE /boards/:id/members/:userId` | src/server/routes/board-members.ts:319 | 13 | 0 | 200x1 403x1 404x11 |
| `DELETE /boards/:id/invites/:inviteId` | src/server/routes/board-members.ts:564 | 13 | 0 | 403x1 404x12 |
| `DELETE /boards/:id/invite-link` | src/server/routes/board-members.ts:612 | 8 | 0 | 200x1 403x1 404x6 |
| `DELETE /boards/:id/share` | src/server/routes/board-share.ts:115 | 8 | 0 | 200x1 403x1 404x6 |
| `DELETE /boards/:id/star` | src/server/routes/boards.ts:932 | 8 | 0 | 200x1 403x1 404x6 |
| `POST /lanes/:id/archive` | src/server/routes/boards.ts:1093 | 65 | 0 | 200x10 403x1 404x52 413x2 |
| `POST /cards/:id/archive` | src/server/routes/boards.ts:1336 | 65 | 0 | 200x1 403x1 404x61 413x2 |
| `POST /boards/:id/cards/bulk` | src/server/routes/card-bulk.ts:241 | 48 | 2: malformed-json, empty-body-json-ct [{] | 403x1 404x11 413x2 422x32 500x2 |
| `DELETE /cards/:id/watch` | src/server/routes/card-detail.ts:778 | 8 | 0 | 200x1 403x1 404x6 |
| `DELETE /labels/:id` | src/server/routes/card-detail.ts:850 | 8 | 0 | 200x1 403x1 404x6 |
| `DELETE /cards/:id/labels/:labelId` | src/server/routes/card-detail.ts:853 | 13 | 0 | 403x1 404x12 |
| `DELETE /cards/:id/members/:userId` | src/server/routes/card-detail.ts:857 | 13 | 0 | 403x1 404x12 |
| `DELETE /checklists/:id` | src/server/routes/card-detail.ts:897 | 8 | 0 | 403x1 404x7 |
| `DELETE /checklist-items/:id` | src/server/routes/card-detail.ts:1049 | 8 | 0 | 403x1 404x7 |
| `DELETE /comments/:id` | src/server/routes/card-detail.ts:1171 | 8 | 0 | 403x1 404x7 |
| `DELETE /comments/:id/reactions` | src/server/routes/card-detail.ts:1207 | 8 | 0 | 403x1 404x7 |
| `DELETE /attachments/:id` | src/server/routes/card-detail.ts:1364 | 8 | 0 | 403x1 404x7 |
| `DELETE /fields/:id` | src/server/routes/card-fields.ts:255 | 8 | 0 | 200x1 403x1 404x6 |
| `DELETE /field-options/:id` | src/server/routes/card-fields.ts:288 | 8 | 0 | 403x1 404x7 |
| `POST /cards/:id/move-to-board` | src/server/routes/card-move-board.ts:104 | 28 | 2: malformed-json, empty-body-json-ct [{] | 403x1 413x2 422x23 500x2 |
| `DELETE /cards/:id/recurrence` | src/server/routes/card-recurrence.ts:105 | 8 | 0 | 403x1 404x7 |
| `DELETE /card-templates/:id` | src/server/routes/card-templates.ts:250 | 8 | 0 | 200x1 403x1 404x6 |
| `DELETE /chat/attachments/:id` | src/server/routes/chat-files.ts:149 | 8 | 0 | 403x1 404x7 |
| `DELETE /conversations/:id/mute` | src/server/routes/chat.ts:1276 | 8 | 0 | 200x1 403x1 404x6 |
| `DELETE /conversations/:id/archive` | src/server/routes/chat.ts:1305 | 8 | 0 | 200x1 403x1 404x6 |
| `DELETE /messages/:id` | src/server/routes/chat.ts:1434 | 8 | 0 | 200x1 403x1 404x6 |
| `DELETE /messages/:id/reactions` | src/server/routes/chat.ts:1514 | 8 | 0 | 200x1 403x1 404x6 |
| `DELETE /messages/:id/pin` | src/server/routes/chat.ts:1529 | 8 | 0 | 403x1 404x7 |
| `DELETE /flows/:id` | src/server/routes/flows.ts:252 | 8 | 0 | 200x1 403x1 404x6 |
| `POST /lanes/:id/move-cards` | src/server/routes/lane-actions.ts:176 | 28 | 2: malformed-json, empty-body-json-ct [{] | 403x1 404x10 413x2 422x13 500x2 |
| `POST /lanes/:id/archive-cards` | src/server/routes/lane-actions.ts:242 | 65 | 0 | 403x1 404x62 413x2 |
| `PATCH /workspaces/:id/members/:userId` | src/server/routes/members.ts:530 | 37 | 2: malformed-json, empty-body-json-ct [{] | 200x2 403x1 404x11 413x2 422x19 500x2 |
| `DELETE /workspaces/:id/members/:userId` | src/server/routes/members.ts:590 | 13 | 0 | 200x1 403x1 404x11 |
| `POST /workspaces/:id/leave` | src/server/routes/members.ts:625 | 65 | 0 | 403x1 404x6 409x56 413x2 |
| `DELETE /workspaces/:id/join-links/:linkId` | src/server/routes/members.ts:772 | 13 | 0 | 200x1 403x1 404x11 |
| `DELETE /workspaces/:id/invites/:inviteId` | src/server/routes/members.ts:960 | 13 | 0 | 200x1 403x1 404x11 |
| `DELETE /saved-filters/:id` | src/server/routes/saved-filters.ts:321 | 8 | 0 | 200x1 403x1 404x6 |
| `POST /workspaces/:id/transfer` | src/server/routes/workspace-settings.ts:106 | 28 | 2: malformed-json, empty-body-json-ct [{] | 403x1 404x10 413x2 422x13 500x2 |
| `POST /workspaces/:id/archive` | src/server/routes/workspace-settings.ts:138 | 65 | 2: malformed-json, empty-body-json-ct [{] | 403x1 413x2 422x60 500x2 |
| `POST /workspaces/:id/restore` | src/server/routes/workspace-settings.ts:156 | 65 | 0 | 403x1 404x62 413x2 |
| `PATCH /admin/users/:id` | src/platform/auth/admin.ts:236 | 32 | 2: malformed-json, empty-body-json-ct [{] | format: 422-no-fields@422:non-admin; 422-no-fields@422:id:id=abc; 422-no-fields@422:id:id=-1 (+24); 403x1 413x2 422x27 500x2 |
| `PUT /admin/users/:id/roles` | src/platform/auth/admin.ts:272 | 30 | 2: malformed-json, empty-body-json-ct [{] | format: 422-no-fields@422:json-string; 422-no-fields@422:json-array; 422-no-fields@422:json-null (+12); 200x4 403x2 404x5 413x2 422x15 500x2 |
| `POST /admin/users/:id/sessions/revoke` | src/platform/auth/admin.ts:335 | 65 | 0 | 200x56 403x2 404x5 413x2 |
| `POST /admin/users/:id/two-factor/disable` | src/platform/auth/admin.ts:362 | 65 | 0 | 200x56 403x2 404x5 413x2 |
| `DELETE /admin/roles/:slug` | src/platform/auth/admin.ts:520 | 8 | 0 | 403x8 |
| `POST /auth/refresh` | src/platform/auth/routes.ts:316 | 59 | 0 | 200x1 403x1 409x55 413x2 |
| `POST /auth/logout` | src/platform/auth/routes.ts:365 | 59 | 0 | 200x56 403x1 413x2 |
| `POST /auth/logout-all` | src/platform/auth/routes.ts:372 | 59 | 0 | 200x10 401x46 403x1 413x2 |
| `DELETE /auth/sessions/:id` | src/platform/auth/security-routes.ts:460 | 8 | 0 | 403x1 404x7 |

## 5xx by probe kind

- malformed-json: 101 routes
- empty-body-json-ct: 101 routes
- ct-json-charset-weird: 3 routes
- extras: 2 routes
- valid: 2 routes
- poison:*: 26 routes
- ct-text: 2 routes
- json-null: 1 routes
- json-array: 1 routes
- json-string: 1 routes
- ct-none: 2 routes
- ct-form: 2 routes
- wrong:*: 1 routes
- id:*: 1 routes

Total requests: 8761; routes: 251; 5xx: 257
