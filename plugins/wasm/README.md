# 把插件 wasm 放这里

清单 `../manifest.json` 的每个条目 `url` 指向本仓库里这个 wasm 文件的 raw 地址，例如：

```
https://raw.githubusercontent.com/xiaomancv/xiaoman/main/plugins/wasm/example.wasm
```

单文件 ≤64MB，`sha256` 用 `sha256sum example.wasm` 生成。
