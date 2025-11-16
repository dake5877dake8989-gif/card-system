const express = require('express');
const mongoose = require('mongoose');
const path = require('path');
const md5 = require('md5');
const bodyParser = require('body-parser');

const app = express();
const PORT = process.env.PORT || 3000;

// 中间件
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));
app.use(express.static('public'));

// MongoDB连接
const MONGODB_URI = 'mongodb+srv://passwordadmin:vY6FyR5tAtmpYLj9@cluster0.zkgpqls.mongodb.net/card_system?retryWrites=true&w=majority';

// 支付配置
const PAYMENT_CONFIG = {
  mchNo: 'M1763127445',
  secretKey: 'Q1o8KJaouC6Q0PCspiHcWNmFzj7zhpPiydoS6n2zTyorpHwS0pJNib0OZxTC7NLGHb4APcqQ6QjNydl1bkNiv4AYafoZ4YqbacIcZMGzgy0i4iOspYSgmiLduL1LDfW1',
  apiDomain: 'http://pay-api.81gf.com',
  productId: '8003'
};

// 管理员账号
const ADMIN_CREDENTIALS = {
  username: 'dake5877',
  password: 'dake8900'
};

// 连接数据库
mongoose.connect(MONGODB_URI)
  .then(() => console.log('MongoDB连接成功'))
  .catch(err => console.log('MongoDB连接失败:', err));

// 数据库模型
const cardSchema = new mongoose.Schema({
  password: String,
  price: Number,
  used: { type: Boolean, default: false },
  usedAt: Date,
  orderNo: String,
  createdAt: { type: Date, default: Date.now }
});

const orderSchema = new mongoose.Schema({
  orderNo: String,
  mchOrderNo: String,
  payOrderId: String,
  amount: Number,
  password: String,
  status: String,
  clientIp: String,
  createdAt: { type: Date, default: Date.now },
  paidAt: Date
});

const Card = mongoose.model('Card', cardSchema);
const Order = mongoose.model('Order', orderSchema);

// 支付签名函数
function generateSignature(params, secretKey) {
  const filteredParams = {};
  Object.keys(params).forEach(key => {
    if (params[key] !== null && params[key] !== '' && params[key] !== undefined) {
      filteredParams[key] = params[key];
    }
  });

  const sortedKeys = Object.keys(filteredParams).sort();
  const pairs = sortedKeys.map(key => `${key}=${filteredParams[key]}`);
  const stringToSign = pairs.join('&') + `&key=${secretKey}`;
  
  return md5(stringToSign).toUpperCase();
}

// 获取当前域名（动态获取，不写死）
function getCurrentDomain(req) {
  const host = req.get('host');
  const protocol = req.secure ? 'https' : 'http';
  return `${protocol}://${host}`;
}

// 路由
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

// 管理员登录
app.post('/admin/login', (req, res) => {
  const { username, password } = req.body;
  if (username === ADMIN_CREDENTIALS.username && password === ADMIN_CREDENTIALS.password) {
    res.json({ success: true });
  } else {
    res.json({ success: false, message: '账号或密码错误' });
  }
});

// 上传卡密
app.post('/admin/upload', async (req, res) => {
  try {
    const { cards } = req.body;
    const cardArray = cards.split('\n').filter(card => card.trim() !== '');
    
    const cardDocs = cardArray.map(card => ({
      password: card.trim(),
      price: 0
    }));
    
    await Card.insertMany(cardDocs);
    res.json({ success: true, count: cardDocs.length });
  } catch (error) {
    res.json({ success: false, message: '上传失败' });
  }
});

// 获取卡密列表
app.get('/admin/cards', async (req, res) => {
  try {
    const cards = await Card.find().sort({ createdAt: -1 });
    res.json({ success: true, cards });
  } catch (error) {
    res.json({ success: false, cards: [] });
  }
});

// 创建支付订单
app.post('/api/create-order', async (req, res) => {
  try {
    const { amount } = req.body;
    const availableCard = await Card.findOne({ used: false });
    
    if (!availableCard) {
      return res.json({ success: false, message: '卡密已售完' });
    }

    const orderNo = 'O' + Date.now() + Math.random().toString(36).substr(2, 5);
    const mchOrderNo = 'M' + Date.now();
    const clientIp = req.headers['x-forwarded-for'] || req.connection.remoteAddress;
    
    // 动态获取当前域名
    const currentDomain = getCurrentDomain(req);

    // 支付参数
    const paymentParams = {
      mchNo: PAYMENT_CONFIG.mchNo,
      mchOrderNo: mchOrderNo,
      productId: PAYMENT_CONFIG.productId,
      amount: parseInt(amount),
      clientIp: clientIp.split(',')[0] || '127.0.0.1',
      notifyUrl: `${currentDomain}/api/payment-callback`,
      reqTime: Date.now(),
      returnUrl: `${currentDomain}/payment-success?orderNo=${orderNo}`
    };

    // 生成签名
    paymentParams.sign = generateSignature(paymentParams, PAYMENT_CONFIG.secretKey);

    // 保存订单
    const order = new Order({
      orderNo: orderNo,
      mchOrderNo: mchOrderNo,
      amount: parseInt(amount),
      password: availableCard.password,
      status: 'pending'
    });
    await order.save();

    res.json({
      success: true,
      paymentUrl: `${PAYMENT_CONFIG.apiDomain}/api/pay/unifiedOrder`,
      paymentParams: paymentParams,
      orderNo: orderNo
    });

  } catch (error) {
    console.error('创建订单错误:', error);
    res.json({ success: false, message: '创建订单失败' });
  }
});

// 支付回调
app.post('/api/payment-callback', async (req, res) => {
  try {
    const callbackParams = req.body;
    
    // 验证签名
    const sign = callbackParams.sign;
    delete callbackParams.sign;
    const calculatedSign = generateSignature(callbackParams, PAYMENT_CONFIG.secretKey);
    
    if (sign !== calculatedSign) {
      return res.send('fail');
    }

    // 处理支付成功
    if (callbackParams.state === '2' || callbackParams.state === '5') {
      const order = await Order.findOne({ mchOrderNo: callbackParams.mchOrderNo });
      if (order && order.status === 'pending') {
        order.status = 'paid';
        order.payOrderId = callbackParams.payOrderId;
        order.paidAt = new Date();
        await order.save();

        // 标记卡密为已使用
        await Card.findOneAndUpdate(
          { password: order.password },
          { used: true, usedAt: new Date(), orderNo: order.orderNo }
        );
      }
    }

    res.send('success');
  } catch (error) {
    console.error('回调处理错误:', error);
    res.send('fail');
  }
});

// 查询订单状态
app.get('/api/order-status/:orderNo', async (req, res) => {
  try {
    const order = await Order.findOne({ orderNo: req.params.orderNo });
    if (order) {
      res.json({ success: true, order });
    } else {
      res.json({ success: false, message: '订单不存在' });
    }
  } catch (error) {
    res.json({ success: false, message: '查询失败' });
  }
});

// 支付成功页面
app.get('/payment-success', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'success.html'));
});

// 启动服务器
app.listen(PORT, () => {
  console.log(`服务器运行在端口 ${PORT}`);
});