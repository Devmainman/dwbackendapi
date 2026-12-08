import Setting from '../models/Setting.js';

export const getPublicSettings = async (req, res) => {
  try {
    const settings = await Setting.findOne().lean();

    if (!settings) {
      return res.status(404).json({
        success: false,
        message: 'Settings not found',
      });
    }

    res.json({
      success: true,
      settings: {
        logoutUrl: settings.logoutUrl || '/auth', // Default fallback
        websiteName: settings.websiteName || '',
        frontendURL: settings.frontendURL || '',
        logo: settings.logo || '',
        icon: settings.icon || '',
        dashboardTheme: settings.dashboardTheme || 'amber',
        // Public site: contact details, social links and the referral commission (Refer a friend page).
        supportEmail: settings.supportEmail || '',
        supportPhone: settings.supportPhone || '',
        supportWhatsapp: settings.supportWhatsapp || '',
        companyAddress: settings.companyAddress || '',
        socials: {
          telegram: settings.socialTelegram || '',
          x: settings.socialX || '',
          instagram: settings.socialInstagram || '',
          facebook: settings.socialFacebook || '',
          linkedin: settings.socialLinkedin || '',
          youtube: settings.socialYoutube || ''
        },
        // Fixed reward per friend who signs up, in the base currency (same fallback the signup uses).
        referralReward: Number(settings.referralCommission) || 0.1,
        baseCurrency: settings.defaultCurrency || 'USD',
      },
    });
  } catch (error) {
    console.error('Public settings fetch error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching public settings',
    });
  }
};
