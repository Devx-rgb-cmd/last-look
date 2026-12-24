// Lets node load the plugin's modules as they are.
import { registerHooks } from 'node:module'
registerHooks({ resolve: (s, c, n) => n(/^\.\/\w+$/.test(s) ? s + '.ts' : s, c) })
