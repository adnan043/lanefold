| endpoint | S1 | S2 | S3 | S4 | S5 | S6 | S7 | S8 | S9 | S10 |
|---|---|---|---|---|---|---|---|---|---|---|
| `GET /workspaces/:id/billing` | 404 | 404 | 404 |  | 404 |  |  |  |  | 200* |
| `POST /workspaces/:id/billing/checkout` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `GET /boards/:id/access-request` | 200* | 200* | 200* | 200* | 200* | 200* |  |  |  |  |
| `POST /boards/:id/access-request` | 202* | 202* | 202* | 202* | 202* | 202* |  |  | 200* |  |
| `GET /boards/:id/access-requests` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /access-requests/:id/approve` | 404 | 404 | 404 |  | 404 |  |  |  | 404* |  |
| `POST /access-requests/:id/decline` | 404 | 404 | 404 |  | 404 |  |  |  | 404* |  |
| `POST /boards/:id/background/upload` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /boards/:id/background/:uploadId/complete` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /boards/:id/background` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `DELETE /boards/:id/background` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /workspaces/:id/boards/archived` | 404 | 404 | 404 |  | 404 |  |  |  |  |  |
| `GET /boards/:id/archived-cards` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `GET /boards/:id/archived-lanes` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /lanes/:id/restore` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /boards/:id/duplicate` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /boards/:id/members` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `GET /boards/:id/members/candidates` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `PUT /boards/:id/members/:userId` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /boards/:id/members/:userId` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /boards/:id/join` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 200* |  |
| `PATCH /boards/:id/sharing` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /boards/:id/invites` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  | 403 |
| `POST /boards/:id/invites` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 | 403 |
| `DELETE /boards/:id/invites/:inviteId` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 | 403 |
| `GET /boards/:id/invite-link` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /boards/:id/invite-link` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /boards/:id/invite-link` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /boards/:id/people` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `GET /boards/:id/share` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /boards/:id/share` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /boards/:id/share` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /boards/:id/stale-days` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `PUT /boards/:id/stale-days` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /boards/:id/workload` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `GET /workspaces/:id/boards` | 404 | 404 | 404 |  | 404 |  |  |  |  |  |
| `POST /workspaces/:id/boards` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 201* |
| `GET /boards/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `PATCH /boards/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PUT /boards/:id/star` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 200* |  |
| `DELETE /boards/:id/star` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 200* |  |
| `GET /boards/:id/rev` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `GET /boards/:id/changes` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /boards/:id/lanes` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PATCH /lanes/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /lanes/:id/move` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /lanes/:id/cards` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /lanes/:id/cards` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PATCH /cards/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /cards/:id/move` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /cards/:id/restore` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /boards/:id/labels` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `GET /cards/:id/detail` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `PATCH /cards/:id/details` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PUT /cards/:id/watch` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 200* |  |
| `DELETE /cards/:id/watch` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 200* |  |
| `GET /cards/:id/activity` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `GET /cards/:id/people` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /boards/:id/labels` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PATCH /labels/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /labels/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PUT /cards/:id/labels/:labelId` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /cards/:id/labels/:labelId` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PUT /cards/:id/members/:userId` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /cards/:id/members/:userId` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /cards/:id/checklists` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PATCH /checklists/:id` | 404 | 404 | 404 | 404 | 404 | 200* |  |  | 404* |  |
| `DELETE /checklists/:id` | 404 | 404 | 404 | 404 | 404 | 200* |  |  | 404* |  |
| `POST /checklists/:id/items` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `PATCH /checklist-items/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `DELETE /checklist-items/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `GET /cards/:id/comments` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /cards/:id/comments` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PATCH /comments/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /comments/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PUT /comments/:id/reactions` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /comments/:id/reactions` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /cards/:id/attachments/link` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /cards/:id/attachments/upload` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /attachments/:id/complete` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `GET /attachments/:id/view` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `PATCH /attachments/:id` | 404 | 404 | 404 | 404 | 404 | 403* |  |  | 403 |  |
| `DELETE /attachments/:id` | 404 | 404 | 404 | 404 | 404 | 403* |  |  | 403 |  |
| `PUT /cards/:id/cover` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /boards/:id/field-values` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /boards/:id/fields` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PUT /boards/:id/fields/order` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PATCH /fields/:id` | 404 | 404 | 404 | 404 | 404 | 200* |  |  | 404* |  |
| `DELETE /fields/:id` | 404 | 404 | 404 | 404 | 404 | 200* |  |  | 404* |  |
| `POST /fields/:id/options` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `PATCH /field-options/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `DELETE /field-options/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `POST /cards/:id/copy` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PUT /cards/:id/fields/:fieldId` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /cards/:id/copy-to-board` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `GET /cards/:id/recurrence` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `PUT /cards/:id/recurrence` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /cards/:id/recurrence` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /workspaces/:id/card-templates` | 404 | 404 | 404 |  | 404 |  |  |  |  |  |
| `POST /workspaces/:id/card-templates` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 201* |
| `POST /cards/:id/save-template` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /cards/:id/apply-template` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `DELETE /card-templates/:id` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `GET /conversations/:id` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `GET /workspaces/:id/members/search` | 404 | 404 | 404 |  | 404 |  |  |  |  |  |
| `POST /messages/:id/card` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `POST /conversations/:id/attachments` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `POST /chat/attachments/:id/complete` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `DELETE /chat/attachments/:id` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `GET /chat/attachments/:id/view` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `GET /workspaces/:id/conversations` | 404 | 404 | 404 |  | 404 |  |  |  |  |  |
| `POST /workspaces/:id/conversations` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 201* |
| `GET /boards/:id/conversation` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /boards/:id/conversation` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 200* |  |
| `GET /conversations/:id/messages` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `POST /conversations/:id/messages` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `POST /conversations/:id/read` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `PUT /conversations/:id/mute` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `DELETE /conversations/:id/mute` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `PUT /conversations/:id/archive` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `DELETE /conversations/:id/archive` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `GET /conversations/:id/members` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `GET /workspaces/:id/chat-people` | 404 | 404 | 404 |  | 404 |  |  |  |  |  |
| `PATCH /messages/:id` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `DELETE /messages/:id` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `PUT /messages/:id/reactions` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `DELETE /messages/:id/reactions` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `PUT /messages/:id/pin` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `DELETE /messages/:id/pin` | 404 | 404 | 404 |  | 404 |  | 404 | 404 |  |  |
| `GET /boards/:id/flows` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /boards/:id/flows` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PATCH /flows/:id` | 404 | 404 | 404 | 404 | 404 | 403* |  |  | 403 |  |
| `DELETE /flows/:id` | 404 | 404 | 404 | 404 | 404 | 403* |  |  | 403 |  |
| `POST /workspaces/:id/import/trello/dry-run` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 200* |
| `POST /workspaces/:id/import/trello/start` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 201* |
| `POST /boards/:id/import/trello/cards` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `GET /boards/:id/export.json` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `GET /boards/:id/export.csv` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /lanes/:id/copy` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /lanes/:id/sort` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PUT /lanes/:id/prefs` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 200* |  |
| `GET /workspaces/:id/members` | 404 | 404 | 404 |  | 404 |  |  |  |  |  |
| `DELETE /workspaces/:id/members/:userId` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `GET /workspaces/:id/join-links` | 404 | 404 | 404 |  | 404 |  |  |  |  | 403 |
| `POST /workspaces/:id/join-links` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `DELETE /workspaces/:id/join-links/:linkId` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `GET /workspaces/:id/invites` | 404 | 404 | 404 |  | 404 |  |  |  |  | 403 |
| `POST /workspaces/:id/invites` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `DELETE /workspaces/:id/invites/:inviteId` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `POST /workspaces/:id/invites/:inviteId/email` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `POST /notifications/:id/read` | 404 | 404 | 404 |  | 404 |  |  |  | 404* |  |
| `GET /boards/:id/saved-filters` | 404 | 404 | 404 | 404 | 404 | 404 |  |  |  |  |
| `POST /boards/:id/saved-filters` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 201* |  |
| `PATCH /saved-filters/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `DELETE /saved-filters/:id` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 404* |  |
| `GET /workspaces/:id/search` | 404 | 404 | 404 |  | 404 |  |  |  |  |  |
| `GET /workspaces/:id/audit` | 404 | 404 | 404 |  | 404 |  |  |  |  | 403 |
| `PATCH /workspaces/:id` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `POST /lanes/:id/archive` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /cards/:id/archive` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /boards/:id/cards/bulk` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /cards/:id/move-to-board` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `POST /lanes/:id/move-cards` | 404 | 404 | 404 | 404 | 404 | 422* |  |  | 403 |  |
| `POST /lanes/:id/archive-cards` | 404 | 404 | 404 | 404 | 404 | 404 |  |  | 403 |  |
| `PATCH /workspaces/:id/members/:userId` | 404 | 404 | 404 |  | 404 |  |  |  | 403 | 403 |
| `POST /workspaces/:id/leave` | 404 | 404 | 404 |  | 404 |  |  |  | 200* | 200* |
| `POST /workspaces/:id/transfer` | 404 | 404 | 404 |  | 404 |  |  |  | 404* | 404* |
| `POST /workspaces/:id/archive` | 404 | 404 | 404 |  | 404 |  |  |  | 404* | 404* |
| `POST /workspaces/:id/restore` | 404 | 404 | 404 |  | 404 |  |  |  | 404* | 404* |
