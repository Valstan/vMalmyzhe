import { isAdmin, type RoleAccessArgs } from './roles'

// Только админ. Правило ролей — одно на портал (access/roles.ts).
export const adminOnly = ({ req: { user } }: RoleAccessArgs): boolean => isAdmin(user)
