/* src/overlay/05-theme-thumbnail.js —— SnowTale 静态缩略图（ui 桶体积，规格 §3.4/§14）。
 * 源图：隔离实例空工作区（零对话）＋深色外观＋运行 5 分钟，1440x1100@2x 整窗截图；空状态问候语块仅在拍摄时
 * visibility:hidden（不改布局）。复拍：证据目录 scratch/p4_thumb4.mjs → results/shots/thumb-src-clean-dark-final.png，再
 *   sips --cropOffset 285 760 -c 640 1600 t.png --out c.png      取 5:2 可见带（输入框上沿积雪＋伙伴）
 *   sips -z 132 330 c.png --out r.png
 *   cwebp -preset picture -q 46 -size 700 -m 6 -pass 8 r.png -o thumb.webp
 * 产物 330x132 WebP（cwebp -size 定码率），原始 672 B（≤ 2400 B 上限；卡片按约 300 CSS px 宽显示、显示时本就
 * 放大）。P5 两次瘦身：分辨率 360x144→330x132、码率 q60/1540→q46/1000；再把取景上移到不含输入框文字行的可见带
 * （文字细节缩到 330 px 只剩噪点，还最吃码率），码率降到 700——显示尺寸下画面更干净，省出的字节留给 P5 复审修复，base64 由
 * python3 -c "import base64;print(base64.b64encode(open('thumb.webp','rb').read()).decode())" 内联。
 * 常量为纯数据（data URL，单行不分块——每处 " + 换行拼接都计 ui 桶字节），构建工具不转换、
 * 原样拼进 overlay；<img> 直接消费 image/webp。 */
var ZU_THEME_THUMBNAIL_SNOWTALE = "data:image/webp;base64,UklGRpgCAABXRUJQVlA4IIwCAAAQHQCdASpKAYQAP+ny8nK1v74qIpIqe/g9CeluvcGMCxw/QYI4W0iRjbBtbSJGgZLhn1l5OBFGjlxHznpdIXFEVqdXrJ218q5ae6febMwTGjASyit1eso0cWlF9ln2HjlAtIdWql3ZRNOBFHQghM/Vcht+ekiGanz/h6jjKU7eUwYtjYgRklFygNouHcle1Be1YJ3MiOEYSyvOEc04yT2KMuQLvzX9fsZCk7n4U97cpc6G/OhuDXc7NPNvMQkP2XkVRVu4wNxk0cM+Nn81v84qYk8LgXSclrBrmVdb+MEBxjKrf+qb1JiJd+6DrRsxJeyAAP4umXqEj1SXabXqC3HnNjDEAVCkPA9Z4nX2TJhT0AENT7Qx/jiv4J9zaQHDMiQK0UaftsEpYivnvWfG34dliuVcNO+D+CG9IbtTrsZmA5DQMNXWFQpR/957ydM6h+97BAwlmzNnLRKvXPOjMBJfZp3vGfyAhSRi/o8/cqmxUFlxeTk3dmq4MhRPD4meLq7T8ySA6Nuq6d/BV6Rb1IwZ2u4qBGP4NuHMKbCUyCxvv6UuczxkF2D1QhK7iGA0tDl/MymUQjX+UxmnVrRDFGHSa2nz4lXTpq/vjudeMYOMCF4uWzqPCVu8rtLYsw6fe8ao9Yk4HY1TXAlgXb7b07UctpswTBphApuDce4agfq46atRigYyNsQGHqlxxWnLNM6gbBQ+vJOeukBIWR0IbSbw5sptToeg5rLPeCJYwSaI1JPOpT0aCc7Ahn/6uaM5dYRtOEhyRJn/cI3GA4kz86YK/0Z+WJkATHnf6yAE/cjC9R34GKbGhi5fm1MQAAZoANhwChkiOHs4SZO0fQU9IzQSIBAFmgFslAd4OAAA";
var ZU_THEME_THUMBNAIL_FROSTRINK = "data:image/webp;base64,UklGRuYAAABXRUJQVlA4TNkAAAAvpEAQAD9gpgGSi5PG5GQUQf2sQSBAscwOU33igxREskG9DxF0U10HFYz5j+ffoD3Jkhqe6GIGHEWS5Di9QnAtB2AWwe1QWAJyAPxfL/GP83ct/4no/wSY4NlfnWvs4NTorZwTRwO9ReLk0cAohOi2EEDUlVKIDokaUWHUQigiFBGKCEUcy+HwFG63lyHnUeT8chxva033h45afc0KqpvD6r0IGK55RCTQpf8O/bYhAUEkUOghA4rBRtiNDBAk8MWyhZDSlCUhUZq5DLcW5iLcWplrtA5S/5EAAA==";
var ZU_THEME_THUMBNAILS = { snowtale: ZU_THEME_THUMBNAIL_SNOWTALE, frostrink: ZU_THEME_THUMBNAIL_FROSTRINK };
