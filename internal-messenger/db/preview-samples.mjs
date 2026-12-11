function samplePdf() {
  const page = content => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << >> /Contents ' + content + ' 0 R >>';
  const drawing = rgb => { const stream = rgb + ' rg 0 0 595 842 re f\n'; return '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream'; };
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] >>',
    page(4), drawing('0 0.7 0'), page(6), drawing('1 0 0')
  ];
  let source = '%PDF-1.4\n', xref = '0000000000 65535 f \n';
  for (const [i, obj] of objects.entries()) {
    xref += String(source.length).padStart(10, '0') + ' 00000 n \n';
    source += (i + 1) + ' 0 obj\n' + obj + '\nendobj\n';
  }
  const offset = source.length;
  return Buffer.from(source + 'xref\n0 7\n' + xref + 'trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n' + offset + '\n%%EOF');
}
export function previewSamples() {
  // A one-pixel PNG and a PDF with green and red A4 portrait pages.
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgWMUAAAFYAKtetXYTAAAAAElFTkSuQmCC', 'base64');
  const content = {'scan.png': image, 'form.pdf': samplePdf(), 'other.bin':Buffer.from([0,1,2]),
    'damaged.png':Buffer.from('invalid image'), 'blocked.png':image, 'slow.png':image};
  return Object.fromEntries(Object.entries(content).map(([name, data]) => [name, data.toString('base64')]));
}
