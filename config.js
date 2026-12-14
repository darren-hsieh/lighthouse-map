// Supabase 專案「lighthouse-map」（ap-northeast-1）。
// 這把 publishable key 本來就是給前端用的，可以公開；真正保護資料的是「情侶暗號」，
// 暗號不寫在程式裡，第一次開 app 時輸入，只存在自己的手機。
export const SUPABASE_URL = 'https://gjhfndmrsnruahhmzmln.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_UVhwX0DOnhqqWS4cs3icdQ_7ysSZeIJ';
export const PHOTO_BUCKET = 'lighthouse-photos';
// 「只有在燈塔附近才能打卡」的距離（公尺），在設定裡開關
export const NEARBY_METERS = 1000;
