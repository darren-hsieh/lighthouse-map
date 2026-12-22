// 全臺 36 座燈塔（交通部航港局「燈塔資訊」清單，2026-12 整理）
// 經緯度依航港局公告之度分換算為十進位；開放參觀欄位以航港局清單為準。
// 開放時間與交通方式會異動，出發前請再查航港局官網：
// https://www.motcmpb.gov.tw/Lighthouse?siteId=1&nodeId=50091
//
// boat: 'yes' = 必須搭船（或搭機）才到得了；'optional' = 可搭船也可走陸路；'no' = 陸路可達

export const SOURCE_URL = 'https://www.motcmpb.gov.tw/Lighthouse?siteId=1&nodeId=50091';

const STD_HOURS = '夏令（4/1–10/31）09:00–18:00；冬令（11/1–3/31）09:00–17:00；每週一休館（遇連假調整）';

export const LIGHTHOUSES = [
  // ── 北部 ──
  { id: 'fuguijiao', name: '富貴角燈塔', region: '北部', place: '新北市石門區富基里（臺灣本島最北端）', lat: 25.29822, lon: 121.53658, open: true,
    hours: STD_HOURS, transport: '開車或騎車到富基漁港，沿富貴角步道步行約 10 分鐘；淡水搭台灣好行皇冠北海岸線至「富基漁港」站。', boat: 'no' },
  { id: 'tamsui', name: '淡水港燈塔', region: '北部', place: '新北市淡水區，淡水港北岸（沙崙／漁人碼頭附近）', lat: 25.17712, lon: 121.42045, open: true,
    hours: '開放參觀（時段以航港局公告為準）', transport: '捷運淡水站轉公車往漁人碼頭、沙崙方向；或從淡水老街搭渡輪到漁人碼頭。', boat: 'no' },
  { id: 'yehliu', name: '野柳燈杆', region: '北部', place: '新北市萬里區野柳地質公園岬角', lat: 25.21375, lon: 121.69755, open: true,
    hours: '依野柳地質公園開園時間（需購買園區門票）', transport: '基隆或淡水搭往金山方向的客運到「野柳」站，步行進入地質公園，沿岬角步道走到底。', boat: 'no' },
  { id: 'keelung', name: '基隆燈塔', region: '北部', place: '基隆市中山區，基隆港西岸碼頭萬人堆鼻', lat: 25.15542, lon: 121.74773, open: true,
    hours: STD_HOURS, transport: '基隆火車站搭公車往中山區、仙洞方向，在燈塔附近下車步行上山；也可開車。', boat: 'no' },
  { id: 'qiuzishan', name: '球子山燈塔', region: '北部', place: '基隆市中山區，球子山頂（基隆港西岸）', lat: 25.14625, lon: 121.74383, open: true,
    hours: '戶外開放（已停用燈器、無人駐守）', transport: '從基隆港西岸往仙洞方向，走球子山登山步道上山。', boat: 'no', note: '燈器已拆除、停用，現為歷史建物。' },
  { id: 'keelungisland', name: '基隆島燈塔', region: '北部', place: '基隆市外海，基隆嶼山頂', lat: 25.19275, lon: 121.78697, open: true,
    hours: '配合基隆嶼開放登島期間（約 4–10 月，天候不佳停航）', transport: '從基隆碧砂漁港或八斗子搭登島船約 30 分鐘，需事先預約船班。', boat: 'yes' },
  { id: 'pengjia', name: '彭佳嶼燈塔', region: '北部', place: '基隆市外海約 56 公里，彭佳嶼', lat: 25.63012, lon: 122.08030, open: false,
    hours: '不開放參觀（偶有專案活動）', transport: '沒有定期船班，無法自行前往。', boat: 'yes' },
  { id: 'bitoujiao', name: '鼻頭角燈塔', region: '北部', place: '新北市瑞芳區，鼻頭角', lat: 25.12873, lon: 121.92368, open: false,
    hours: '燈塔本體不開放，可走步道遠眺', transport: '基隆或瑞芳搭往福隆方向的客運到「鼻頭」站，走鼻頭角步道。', boat: 'no' },
  { id: 'sandiaojiao', name: '三貂角燈塔', region: '北部', place: '新北市貢寮區馬崗（臺灣本島最東端）', lat: 25.00755, lon: 122.00200, open: true,
    hours: STD_HOURS, transport: '搭火車到福隆站，轉台灣好行或計程車到三貂角；開車走台 2 線。', boat: 'no' },
  { id: 'baishajia', name: '白沙岬燈塔', region: '北部', place: '桃園市觀音區白沙岬', lat: 25.04130, lon: 121.07627, open: true,
    hours: STD_HOURS, transport: '開車或騎車最方便；大眾運輸可從中壢搭往觀音、新屋方向的客運，再步行。', boat: 'no' },

  // ── 中部 ──
  { id: 'taichungport', name: '臺中港燈塔', region: '中部', place: '臺中市梧棲區，臺中港區內', lat: 24.28803, lon: 120.52322, open: false,
    hours: '位於港區管制範圍，不開放參觀', transport: '可在臺中港區外（梧棲漁港一帶）遠眺。', boat: 'no' },
  { id: 'gaomei', name: '高美燈塔', region: '中部', place: '臺中市清水區，高美濕地旁', lat: 24.31272, lon: 120.55131, open: true,
    hours: '開放參觀（時段以航港局公告為準）', transport: '臺中搭公車 178、179 或台灣好行到「高美濕地」站，步行即達。', boat: 'no', note: '燈器已拆除、停用。' },
  { id: 'fangyuan', name: '芳苑燈塔', region: '中部', place: '彰化縣芳苑鄉王功漁港旁', lat: 23.97117, lon: 120.32408, open: true,
    hours: STD_HOURS, transport: '彰化或員林搭往王功的客運到「王功」站，步行到漁港。', boat: 'no' },

  // ── 南部 ──
  { id: 'wengangdui', name: '塭港堆燈塔', region: '南部', place: '嘉義縣東石鄉外海沙洲', lat: 23.44587, lon: 120.04087, open: false,
    hours: '不開放參觀', transport: '位於外海沙洲，沒有一般交通方式；可在東石漁人碼頭遠眺。', boat: 'yes' },
  { id: 'guosheng', name: '國聖港燈塔', region: '南部', place: '臺南市七股區，頂頭額汕沙洲', lat: 23.10072, lon: 120.03600, open: true,
    hours: '戶外開放（注意潮汐、天候）', transport: '開車到七股網仔寮汕或頂頭額汕附近，步行走沙洲（看好潮汐）；也可參加七股潟湖膠筏遊程。', boat: 'optional', note: '臺灣本島最西端的燈塔。' },
  { id: 'anping', name: '安平燈塔', region: '南部', place: '臺南市安平區安港路 202 號', lat: 22.99075, lon: 120.14697, open: true,
    hours: '園區整建中，自 2026/1/15 起封閉，重新開放日期請看航港局公告', transport: '臺南市區搭公車往安平方向，在安平港附近下車步行；開車也方便。', boat: 'no' },
  { id: 'kaohsiung', name: '高雄燈塔', region: '南部', place: '高雄市旗津區旗後山頂（旗下巷 34 號）', lat: 22.61540, lon: 120.26492, open: true,
    hours: '開放參觀，有夜間開放；團體請於 3 天前電話預約 07-5715021', transport: '捷運西子灣站走到鼓山輪渡站，搭渡輪約 5 分鐘到旗津，再走旗後山步道上山；也可開車走過港隧道。', boat: 'optional' },
  { id: 'liuqiu', name: '琉球嶼燈塔', region: '南部', place: '屏東縣琉球鄉（小琉球）山頂', lat: 22.32882, lon: 120.36652, open: true,
    hours: STD_HOURS, transport: '從東港搭船約 25 分鐘到小琉球（白沙港或大福港），島上騎機車或搭環島公車。', boat: 'yes' },
  { id: 'eluanbi', name: '鵝鑾鼻燈塔', region: '南部', place: '屏東縣恆春鎮鵝鑾鼻公園內', lat: 21.90225, lon: 120.85267, open: true,
    hours: '依鵝鑾鼻公園開園時間（需購買門票）', transport: '高雄搭墾丁快線到墾丁，轉墾丁街車到「鵝鑾鼻」站；或開車走台 26 線。', boat: 'no' },

  // ── 東部 ──
  { id: 'suao', name: '蘇澳燈塔', region: '東部', place: '宜蘭縣蘇澳鎮，蘇澳港北側', lat: 24.59988, lon: 121.88478, open: false,
    hours: '不開放參觀', transport: '可在蘇澳港、北方澳附近遠眺。', boat: 'no' },
  { id: 'qilaibi', name: '奇萊鼻燈塔', region: '東部', place: '花蓮縣新城鄉，花蓮港北端奇萊鼻岬角', lat: 24.01595, lon: 121.64388, open: false,
    hours: '平時不開放（航海節期間曾限定開放）', transport: '花蓮市區開車或騎車往七星潭北端，可在附近遠眺。', boat: 'no' },
  { id: 'hualienport', name: '花蓮港燈塔', region: '東部', place: '花蓮市，花蓮港花崗山', lat: 23.97475, lon: 121.61355, open: false,
    hours: '平時不開放（航海節期間曾限定開放）', transport: '花蓮火車站搭公車或騎車到花蓮港區附近。', boat: 'no' },
  { id: 'lyudao', name: '綠島燈塔', region: '東部', place: '臺東縣綠島鄉，西北海岸高地（近南寮漁港）', lat: 22.67655, lon: 121.46647, open: true,
    hours: STD_HOURS, transport: '從臺東富岡漁港搭船約 50 分鐘（或從臺東機場搭小飛機），到綠島後騎機車約 5 分鐘。', boat: 'yes' },
  { id: 'lanyu', name: '蘭嶼燈塔', region: '東部', place: '臺東縣蘭嶼鄉，島西北方山頂', lat: 22.08092, lon: 121.50303, open: false,
    hours: '暫不開放（上山道路常有落石）', transport: '從臺東富岡或屏東後壁湖搭船（或從臺東搭小飛機）到蘭嶼，騎機車到山下遠眺。', boat: 'yes' },

  // ── 澎湖 ──
  { id: 'yuweng', name: '漁翁島燈塔', region: '澎湖', place: '澎湖縣西嶼鄉（西嶼）西南端外垵', lat: 23.56255, lon: 119.46912, open: true,
    hours: STD_HOURS, transport: '搭飛機或從嘉義布袋、高雄搭船到馬公，再開車或騎機車過澎湖跨海大橋到西嶼外垵。', boat: 'yes', note: '又稱西嶼燈塔，臺灣現存最古老的燈塔之一。' },
  { id: 'mudou', name: '目斗嶼燈塔', region: '澎湖', place: '澎湖縣白沙鄉北方外海，目斗嶼', lat: 23.78653, lon: 119.60047, open: false,
    hours: '平時不開放（航海節期間曾限定開放）', transport: '從澎湖白沙赤崁或岐頭搭北海遊程船繞島遠眺。', boat: 'yes', note: '全臺最高的燈塔之一，黑白相間的塔身。' },
  { id: 'chamu', name: '查母嶼燈塔', region: '澎湖', place: '澎湖縣湖西鄉東方外海，查母嶼礁岩', lat: 23.53527, lon: 119.72510, open: true,
    hours: '戶外礁岩，請勿攀登；需視天候', transport: '從馬公或湖西搭東海遊程船靠近查母嶼遠眺。', boat: 'yes', note: '礁岩濕滑危險，請勿攀登燈塔。' },
  { id: 'huayu', name: '花嶼燈塔', region: '澎湖', place: '澎湖縣望安鄉，花嶼', lat: 23.40267, lon: 119.31645, open: true,
    hours: STD_HOURS, transport: '從馬公搭往花嶼的交通船（班次少，請先查船期），或包船。', boat: 'yes' },
  { id: 'dongji', name: '東吉嶼燈塔', region: '澎湖', place: '澎湖縣望安鄉，東吉嶼（澎湖南方四島國家公園）', lat: 23.26133, lon: 119.66942, open: true,
    hours: STD_HOURS, transport: '從馬公搭南海遊程船或交通船約 1 小時到東吉嶼，上岸步行到燈塔。', boat: 'yes' },
  { id: 'qimei', name: '七美嶼燈塔', region: '澎湖', place: '澎湖縣七美鄉，七美嶼南端崖頂', lat: 23.19008, lon: 119.42812, open: false,
    hours: '平時不開放（航海節期間曾限定開放），可在外面看', transport: '從馬公搭船約 1.5 小時（或從高雄搭機）到七美，島上騎機車。', boat: 'yes' },

  // ── 金門 ──
  { id: 'beiding', name: '北椗島燈塔', region: '金門', place: '金門縣金湖鎮東北方外海，北椗島', lat: 24.42698, lon: 118.50513, open: false,
    hours: '不開放參觀', transport: '沒有定期船班；可從金門東岸遠眺。', boat: 'yes' },
  { id: 'dongding', name: '東椗島燈塔', region: '金門', place: '金門縣東南方外海，東椗島山頂', lat: 24.16187, lon: 118.23370, open: false,
    hours: '不開放參觀', transport: '沒有定期船班，無法自行前往。', boat: 'yes' },
  { id: 'wuqiu', name: '烏坵嶼燈塔', region: '金門', place: '金門縣烏坵鄉，大坵（烏坵嶼）', lat: 24.99200, lon: 119.45303, open: false,
    hours: '軍事管制區，不開放參觀', transport: '僅有不定期的補給船，一般人無法前往。', boat: 'yes' },

  // ── 馬祖 ──
  { id: 'dongyin', name: '東引島燈塔', region: '馬祖', place: '連江縣東引鄉，東引島東坡', lat: 26.36578, lon: 120.51055, open: true,
    hours: STD_HOURS, transport: '基隆搭台馬輪約 8 小時到東引（中柱港），或從南竿搭船；島上步行或騎車。', boat: 'yes' },
  { id: 'dongju', name: '東莒島燈塔', region: '馬祖', place: '連江縣莒光鄉，東莒島東北角', lat: 25.96767, lon: 119.98575, open: true,
    hours: STD_HOURS + '（館內有東莒島燈塔常設展）', transport: '搭飛機或台馬輪到南竿，從福澳港搭船約 50 分鐘到東莒猛澳港，島上步行或騎車。', boat: 'yes', note: '國定古蹟，又名東犬燈塔。' },

  // ── 南海 ──
  { id: 'taiping', name: '太平島燈塔', region: '南海', place: '高雄市旗津區（行政區），南沙群島太平島', lat: 10.37488, lon: 114.36330, open: false,
    hours: '不開放參觀', transport: '位於南沙群島，一般民眾無法前往。', boat: 'yes', inset: true },
];

// 預設已亮燈（首次使用、尚未連線時也會顯示）
// 有專屬 3D 模型的燈塔（assets/lighthouses/<id>.glb，由 tools/build-lighthouses.py 產生），其他的用共用造型
export const MODEL_IDS = ['kaohsiung', 'eluanbi', 'fuguijiao'];

export const DEFAULT_LIT = ['kaohsiung'];
