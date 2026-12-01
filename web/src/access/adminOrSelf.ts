import type { Access } from 'payload'

import { isAdmin } from './roles'

// Админ читает/правит всех; обычный пользователь — только свою запись.
// Правило ролей — одно на портал (access/roles.ts).
export const adminOrSelf: Access = ({ req: { user } }) => {
  if (!user) return false
  if (isAdmin(user)) return true
  return {
    id: {
      equals: user.id,
    },
  }
}
