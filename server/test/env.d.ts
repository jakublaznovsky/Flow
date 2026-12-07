import type * as Main from '../src/index'

declare global {
  namespace Cloudflare {
    interface Env extends Main.Env {}
    interface GlobalProps {
      mainModule: typeof Main
      durableNamespaces: 'SpaceObject'
    }
  }
}
