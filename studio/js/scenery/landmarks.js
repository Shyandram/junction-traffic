// The buildings of a place that have a model of their own (the place's landmarks.json: which building of the map or, `building`, of the city model, which model of
// render/landmarks, its dimensions with what each rests on, and the sources; look "assumed": a usual form, nothing shows this one).
// Without the file they are drawn like any other.
export function attachLandmarks(buildings, data) {
  for (const row of data?.landmarks ?? []) {
    const building = buildings.find(b => row.osm ? `way/${b.id}` === row.osm : b.id === row.building);
    if (!building) continue;
    building.landmark = row;
    // parts of it that the map or the city model has as buildings of their own: the one model stands for them all
    const parts = buildings.filter(b => row.also?.includes(row.osm ? `way/${b.id}` : b.id));
    for (const part of parts) part.landmark = { drawn_with: row.osm ?? row.building };
    for (const b of [building, ...parts]) delete b.house; // not one of the town's usual houses (houseWords)
  }
}

export function landmarkWords(buildings) {
  const names = keep => buildings.filter(b => b.landmark?.name && keep(b.landmark)).map(b => b.landmark.name).join("、");
  const own = names(row => !row.building && row.look !== "assumed"), usual = names(row => row.look === "assumed"), front = names(row => row.building);
  return (own && `${own}依公開授權的照片與文史說明自行建模，位置與輪廓取自地圖，高度、細部尺寸與顏色是由照片比例推定的，不是實測。`)
    + (front && `${front}的臨街正面依公開授權的照片自行建模，輪廓與總高取自城市模型，窗、飾帶、鐘面等細部尺寸與顏色是由照片比例推定的，不是實測；店名與商標沒有畫。`)
    + (usual && `${usual}沒有可用的公開照片：地圖標為廟，畫成一般小廟的樣子，外觀是假設的。`);
}
