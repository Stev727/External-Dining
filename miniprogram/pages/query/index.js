const app = getApp();

Page({
  data: {
    qmode: 'meal', // meal=订餐查询 visit=我的来访
    code: '',
    phone: '',
    mealDate: '',
    orders: [],
    routeMaps: {},
    placeNames: { canteen: '员工食堂', executive: '高管餐厅' },
    loaded: false,
    myLoaded: false,
    visits: [],
    visitsLoaded: false
  },

  onLoad(options) {
    this.setData({ code: options.code || '' });
    if (options.code) this.query();
    if (options.tab === 'visit') this.setData({ qmode: 'visit' });
  },

  onShow() {
    // 每次进入自动刷新本人全部记录（订餐 + 来访，按微信身份关联，多次记录各自独立展示）
    this.loadMy();
    this.loadVisits();
  },

  goApply() {
    wx.navigateBack({ fail: () => wx.navigateTo({ url: '/pages/apply/index' }) });
  },

  switchTab(e) {
    this.setData({ qmode: e.currentTarget.dataset.mode });
  },

  onInput(e) {
    this.setData({ [e.currentTarget.dataset.field]: e.detail.value });
  },

  onDateChange(e) {
    this.setData({ mealDate: e.detail.value });
  },

  // 本人订餐记录（微信身份自动带出，无需输入）
  loadMy() {
    app.request({ url: '/api/order/my' }).then(r => {
      if (r.code !== 0) return wx.showToast({ title: r.msg || '加载失败', icon: 'none' });
      this.renderOrders(r.data.orders, r.data.placeNames, r.data.routeMaps);
      this.setData({ loaded: true, myLoaded: true });
    });
  },

  // 订单渲染映射（本人记录与手动查询共用）
  renderOrders(rows, placeNames, routeMaps) {
    const orders = rows.map(o => ({
      ...o,
      mealTypeStr: o.meal_type.split(',').map(m => ({ breakfast: '早餐', lunch: '午餐', dinner: '晚餐' }[m])).join('、'),
      placeStr: o.assigned_place ? placeNames[o.assigned_place] : '',
      imgs: o.assigned_place ? ((routeMaps[o.assigned_place] || []).filter(x => x.img_path).map(x => x.img_path)) : [],
      entryDesc: o.assigned_place ? (((routeMaps[o.assigned_place] || []).find(x => x.sort === 0) || {}).entry_desc || '') : '',
      statusText: o.status === 'pending' ? '⏳ 待分配' : o.status === 'assigned' ? '✅ 已分配' : o.status === 'cancelled' ? '🚫 已取消' : '❌ 已拒绝',
      canCancel: !!o.can_cancel
    }));
    this.setData({ orders });
  },

  // 手动查询（凭证码 / 手机号，用于查他人代订或换手机后的记录；手机号可免日期）
  query() {
    const { code, phone, mealDate } = this.data;
    if (!code && !phone) return wx.showToast({ title: '请输入凭证码或手机号', icon: 'none' });
    const data = code ? { query_code: code } : (mealDate ? { phone, meal_date: mealDate } : { phone });
    app.request({ url: '/api/order/query', method: 'POST', data }).then(r => {
      if (r.code !== 0) return wx.showToast({ title: r.msg, icon: 'none' });
      this.renderOrders(r.data.orders, r.data.placeNames, r.data.routeMaps);
      this.setData({ loaded: true });
    });
  },

  // 一键获取微信手机号 → 直接查询订餐记录（免手动输入）
  onGetPhoneQuery(e) {
    if (!e.detail.code) return; // 用户拒绝授权
    app.request({ url: '/api/wx/phone', method: 'POST', data: { code: e.detail.code } }).then(r => {
      if (r.code !== 0 || !r.data.phone) return wx.showToast({ title: r.msg || '获取手机号失败', icon: 'none' });
      this.setData({ phone: r.data.phone, code: '' });
      this.query();
    });
  },

  // 一键获取微信手机号 → 直接查来访记录
  onGetPhoneVisit(e) {
    if (!e.detail.code) return;
    app.request({ url: '/api/wx/phone', method: 'POST', data: { code: e.detail.code } }).then(r => {
      if (r.code !== 0 || !r.data.phone) return wx.showToast({ title: r.msg || '获取手机号失败', icon: 'none' });
      this.loadVisitsByPhone(r.data.phone);
    });
  },

  loadVisitsByPhone(phone) {
    this._visitByPhone = phone;
    app.request({ url: '/api/visit/byphone', method: 'POST', data: { phone } }).then(r => {
      if (r.code !== 0) return wx.showToast({ title: r.msg || '查询失败', icon: 'none' });
      const visits = r.data.map(v => ({
        ...v,
        statusText: { pending: '⏳ 待被访人确认', confirmed: '✅ 被访人已确认', declined: '❌ 被访人无法接待', cancelled: '🚫 已取消' }[v.status] || v.status,
        canCancel: !!v.can_cancel
      }));
      this.setData({ visits, visitsLoaded: true });
    });
  },

  // 取消就餐（截止时间前可操作，后端二次校验）
  cancelOrder(e) {
    const { id, code } = e.currentTarget.dataset;
    wx.showModal({
      title: '取消就餐',
      content: `确认取消凭证码 ${code} 的订餐？区域接待人员会收到取消通知。`,
      success: res => {
        if (!res.confirm) return;
        app.request({ url: '/api/order/cancel', method: 'POST', data: { id } }).then(r => {
          if (r.code === 0) {
            wx.showToast({ title: '已取消就餐', icon: 'success' });
            this.query();
          } else {
            wx.showModal({ title: '取消失败', content: r.msg, showCancel: false });
          }
        });
      }
    });
  },

  // ===== 我的来访 =====
  loadVisits() {
    app.request({ url: '/api/visit/my' }).then(r => {
      if (r.code !== 0) return wx.showToast({ title: r.msg || '加载失败', icon: 'none' });
      const visits = r.data.map(v => ({
        ...v,
        statusText: { pending: '⏳ 待被访人确认', confirmed: '✅ 被访人已确认', declined: '❌ 被访人无法接待', cancelled: '🚫 已取消' }[v.status] || v.status,
        canCancel: !!v.can_cancel
      }));
      this.setData({ visits, visitsLoaded: true });
    });
  },

  cancelVisit(e) {
    const { id, code } = e.currentTarget.dataset;
    wx.showModal({
      title: '取消来访',
      content: `确认取消登记码 ${code} 的来访？门卫会收到撤放行通知。`,
      success: res => {
        if (!res.confirm) return;
        app.request({ url: '/api/visit/cancel', method: 'POST', data: { id } }).then(r => {
          if (r.code === 0) {
            wx.showToast({ title: '已取消来访', icon: 'success' });
            // 按来源刷新：手机号查询的用手机号刷，否则按微信身份刷
            if (this._visitByPhone) this.loadVisitsByPhone(this._visitByPhone);
            else this.loadVisits();
          } else {
            wx.showModal({ title: '取消失败', content: r.msg, showCancel: false });
          }
        });
      }
    });
  },

  previewImg(e) {
    const { urls, current } = e.currentTarget.dataset;
    wx.previewImage({ urls, current });
  },

  // 来访记录点击地点 → 微信内置地图导航（DECIMAL 后端返回字符串，需转数值）
  openVisitMap(e) {
    const { name, lat, lng, area } = e.currentTarget.dataset;
    const latitude = Number(lat), longitude = Number(lng);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    wx.openLocation({ latitude, longitude, name, address: (area || '') + ' ' + (name || ''), scale: 16 });
  }
});
