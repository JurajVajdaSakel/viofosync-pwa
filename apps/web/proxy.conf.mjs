export default [
  {
    context: ['/api'],
    target: 'http://127.0.0.1:8080',
    secure: false,
    ws: true,
    changeOrigin: true,
  },
  {
    context: ['/setup'],
    target: 'http://127.0.0.1:8080',
    secure: false,
    changeOrigin: true,
    bypass(req) {
      return req.method === 'GET' ? '/index.html' : null;
    },
  },
];
