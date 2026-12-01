import { isStaff, type RoleAccessArgs } from './roles'

// Серверный write-authz: только персонал (admin/editor), НЕ «любой authenticated».
// Это и есть pool #015 — серверный access должен 1:1 совпадать с клиентским edit-гейтом.
// Правило ролей — одно на портал (access/roles.ts).
export const adminOrEditor = ({ req: { user } }: RoleAccessArgs): boolean => isStaff(user)
