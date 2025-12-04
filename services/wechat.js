const axios = require('axios');
require('dotenv').config();

class WechatService {
  constructor() {
    this.appid = process.env.WX_APPID;
    this.secret = process.env.WX_SECRET;
    this.accessToken = null;
    this.tokenExpireTime = 0;
  }

  // 获取 access_token
  async getAccessToken() {
    if (this.accessToken && Date.now() < this.tokenExpireTime) {
      return this.accessToken;
    }

    try {
      const response = await axios.get(
        `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${this.appid}&secret=${this.secret}`
      );

      if (response.data.access_token) {
        this.accessToken = response.data.access_token;
        // 提前5分钟过期
        this.tokenExpireTime = Date.now() + (response.data.expires_in - 300) * 1000;
        return this.accessToken;
      } else {
        throw new Error(response.data.errmsg);
      }
    } catch (error) {
      console.error('获取access_token失败:', error);
      throw error;
    }
  }

  // 通过code获取openid
  async code2Session(code) {
    try {
      const response = await axios.get(
        `https://api.weixin.qq.com/sns/jscode2session?appid=${this.appid}&secret=${this.secret}&js_code=${code}&grant_type=authorization_code`
      );

      if (response.data.openid) {
        return response.data;
      } else {
        throw new Error(response.data.errmsg);
      }
    } catch (error) {
      console.error('code2Session失败:', error);
      throw error;
    }
  }

  // 发送订阅消息
  async sendSubscribeMessage(openid, templateId, data, page = '') {
    try {
      const accessToken = await this.getAccessToken();

      const response = await axios.post(
        `https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=${accessToken}`,
        {
          touser: openid,
          template_id: templateId,
          page: page,
          data: data,
          miniprogram_state: 'trial' // developer: 开发版, trial: 体验版, formal: 正式版
        }
      );

      if (response.data.errcode === 0) {
        console.log('✅ 订阅消息发送成功');
        return true;
      } else {
        console.error('❌ 发送失败:', response.data);
        return false;
      }
    } catch (error) {
      console.error('发送订阅消息失败:', error);
      return false;
    }
  }
}

module.exports = new WechatService();
