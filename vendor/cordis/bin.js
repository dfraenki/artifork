#!/usr/bin/env node

import { Context } from '@artifork/cordis'
import { pathToFileURL } from 'node:url'
import Loader from '@artifork/cordis-plugin-loader'

const ctx = new Context()
ctx.baseUrl = pathToFileURL(process.cwd()).href + '/'

await ctx.plugin(Loader)
await ctx.loader.create({
  name: '@artifork/cordis-plugin-include',
  config: {
    path: './cordis.yml',
  },
})
