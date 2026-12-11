// 検索の結果のキャッシュのキーの公開部分。資格や部屋を失ったときの後片付け（cases・channels）が使う。
// index.ts とは分ける：index.ts は案件の機能（cases）を参照する部品を含むため、cases や channels から index.ts を参照すると循環になる。
export { searchKeys, type MessageSearchConditions } from "./api/query-keys";
