/**
 * Health check aggregation: GET /health on the gateway queries the readiness
 * endpoint (/ready, dependencies included) of every service in parallel (NGINX
 * subrequests) and returns one consolidated status.
 */
var SERVICES = [
  'auth-service',
  'customer-service',
  'inventory-service',
  'order-service',
  'payment-service',
  'shipping-service',
  'notification-service',
  'cart-service',
];

function check(r, name) {
  var startedAt = Date.now();
  return r.subrequest('/_health/' + name).then(
    function (reply) {
      var details = null;
      try {
        details = JSON.parse(reply.responseText);
      } catch (e) {
        details = null;
      }
      var status = reply.status === 200 ? (details && details.status) || 'UP' : 'DOWN';
      return {
        service: name,
        status: status,
        httpStatus: reply.status,
        responseTimeMs: Date.now() - startedAt,
        checks: details && details.checks ? details.checks : {},
      };
    },
    function (error) {
      return { service: name, status: 'DOWN', error: String(error), responseTimeMs: Date.now() - startedAt };
    }
  );
}

function aggregate(r) {
  Promise.all(SERVICES.map(function (name) { return check(r, name); })).then(function (results) {
    var down = results.filter(function (s) { return s.status === 'DOWN'; }).length;
    var degraded = results.filter(function (s) { return s.status === 'DEGRADED'; }).length;
    var status = down === results.length ? 'DOWN' : down > 0 || degraded > 0 ? 'DEGRADED' : 'UP';
    var body = {
      status: status,
      gateway: 'UP',
      timestamp: new Date().toISOString(),
      summary: { total: results.length, up: results.length - down - degraded, degraded: degraded, down: down },
      services: results,
    };
    r.headersOut['Content-Type'] = 'application/json';
    r.return(down > 0 ? 503 : 200, JSON.stringify(body));
  });
}

export default { aggregate };
