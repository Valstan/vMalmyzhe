import type { CollectionConfig } from 'payload'

import { adminOnly } from '../access/adminOnly'
import { adminOrEditor } from '../access/adminOrEditor'
import { adminOrSelf } from '../access/adminOrSelf'

export const Users: CollectionConfig = {
  slug: 'users',
  labels: {
    singular: 'Пользователь',
    plural: 'Пользователи',
  },
  access: {
    // Кто может войти в админку: персонал (админ + редактор).
    // Правило — из общего хелпера, а не копия здесь (промт КАРМАНА #422):
    // раньше оно было написано инлайном и разошлось с тем же правилом у
    // остальных коллекций.
    admin: adminOrEditor,
    create: adminOnly,
    delete: adminOnly,
    read: adminOrSelf,
    update: adminOrSelf,
  },
  admin: {
    defaultColumns: ['name', 'email', 'roles'],
    useAsTitle: 'name',
  },
  // G339: auth.cookies для __Host- префикса — Secure + SameSite=Lax + без Domain.
  // cookiePrefix='__Host-payload' задаётся в payload.config.ts → итоговая cookie
  // '__Host-payload-token'. Браузер принимает только с Secure + Path=/.
  auth: {
    cookies: {
      secure: true,
      sameSite: 'Lax',
    },
  },
  fields: [
    {
      name: 'name',
      type: 'text',
      label: 'Имя',
    },
    {
      name: 'roles',
      type: 'select',
      label: 'Роли',
      hasMany: true,
      required: true,
      defaultValue: ['editor'],
      saveToJWT: true,
      options: [
        { label: 'Администратор', value: 'admin' },
        { label: 'Редактор', value: 'editor' },
      ],
      access: {
        // Менять роли может только админ (защита от самоповышения привилегий).
        // Тот же хелпер, что и у остальных правил (промт КАРМАНА #422): раньше
        // правило «только админ» было написано здесь копией.
        update: adminOnly,
      },
    },
  ],
  timestamps: true,
}
