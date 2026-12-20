/* Follow-up credit uses recorded work, independent of current assignment. */
(function(root) {
  const dateFormatter = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Jakarta',year:'numeric',month:'2-digit',day:'2-digit'});
  function dateKey(date) {
    return dateFormatter.format(date);
  }
  function activity(records, names, period = 'all', now = new Date()) {
    const latest = Billing.latest(records);
    const eligible = new Set([...latest.values()].filter(Billing.isEligible).map(row => row.customerId));
    const today = dateKey(now);
    const start = period === 'all' ? '' : period === 'month' ? today.slice(0,7) + '-01' : period === 'week'
      ? dateKey(new Date(Date.parse(today + 'T12:00:00+07:00') - 6 * 86400000)) : today;
    const credits = new Map(names.map(name => [name,new Set()]));
    const team = new Set();
    const seen = new Set();
    for (const row of records) {
      if (!eligible.has(row.customerId)) continue;
      let events;
      try { events = JSON.parse(row.history || '[]'); } catch { continue; }
      if (!Array.isArray(events)) continue;
      for (const event of events) {
        if (!event || !event.officer || !Billing.statuses.includes(event.status) || event.status === Billing.statuses[0] ||
          !Number.isFinite(Date.parse(event.at))) continue;
        const key = dateKey(new Date(event.at));
        if (key < start || key > today || Date.parse(event.at) > now.getTime()) continue;
        const id = row.customerId + ':' + event.id;
        if (seen.has(id)) continue;
        seen.add(id);
        if (!credits.has(event.officer)) credits.set(event.officer,new Set());
        credits.get(event.officer).add(row.customerId);
        team.add(row.customerId);
      }
    }
    const ranking = [...credits].map(([name,ids]) => ({name,count:ids.size}))
      .sort((a,b) => b.count - a.count || a.name.localeCompare(b.name,'id'));
    let rank = 0;
    ranking.forEach((item,index) => {
      if (index === 0 || ranking[index-1].count !== item.count) rank = index + 1;
      item.rank = item.count ? rank : 0;
    });
    return {ranking,total:team.size};
  }
  root.FollowupActivity = {activity,dateKey};
})(globalThis);
