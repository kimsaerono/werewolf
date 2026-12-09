import { createApp } from "vue"
import Antd from "ant-design-vue"
import App from "./App.vue"
import DisplayRoot from "./components/DisplayRoot.vue"
import "ant-design-vue/dist/reset.css"

// `?view=display` → 玩家公屏独立窗口（只读镜像，不初始化 useGame 单例）
const isDisplay = new URLSearchParams(location.search).get("view") === "display"
const root = isDisplay ? DisplayRoot : App

createApp(root).use(Antd).mount("#app")
