// Одно правило ролей на весь портал.
//
// Причина (промт КАРМАНА #422). «Кто считается персоналом» и «кто админ» было
// написано вручную в четырёх access-хелперах (adminOnly, adminOrEditor,
// adminOrSelf, authenticatedOrPublished) и ещё дважды инлайном в
// collections/Users.ts — шесть копий одного правила. Копии разъезжались:
// инлайн в Users.ts отличался от готовых хелперов даже по форме записи, и
// правка правила в одном месте не трогала остальные.
//
// Правило: ПРАВО ДАЁТ РОЛЬ, а не факт входа.

// Пользователь — только в части ролей (остальное правилу ролей не нужно).
export type RoleUser = { roles?: unknown } | null | undefined

// Аргументы access-правила: коллекционный access и access поля дают одно и
// то же (`{ req: { user } }`), поэтому правило одно и для них.
export type RoleAccessArgs = {
  req: {
    user?: RoleUser
  }
}

// Роли пользователя — всегда массив (не-массив ролей = ролей нет).
export const userRoles = (user: RoleUser): unknown[] => {
  const roles = user?.roles
  return Array.isArray(roles) ? roles : []
}

// Есть ли у пользователя роль.
export const hasRole = (user: RoleUser, role: string): boolean =>
  userRoles(user).includes(role)

// Персонал: админ или редактор.
export const isStaff = (user: RoleUser): boolean =>
  hasRole(user, 'admin') || hasRole(user, 'editor')

// Админ (и только админ) — защита от самоповышения привилегий.
export const isAdmin = (user: RoleUser): boolean => hasRole(user, 'admin')
