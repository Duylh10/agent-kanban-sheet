function doGet(e) {
  var bang = "";
  if (e && e.parameter && e.parameter.bang && BANG_HOP_LE[e.parameter.bang]) {
    bang = e.parameter.bang;
  }
  var t = HtmlService.createTemplateFromFile("Index");
  t.bangMacDinh = bang;
  return t.evaluate()
    .setTitle("Bảng việc")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

function include(ten) {
  return HtmlService.createHtmlOutputFromFile(ten).getContent();
}
